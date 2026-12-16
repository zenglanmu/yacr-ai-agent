// Plugin-level MCP service runtime.
//
// The long-poll bridge lives here instead of inside the sidebar component so
// it keeps running after the sidebar closes while the service is started, and
// starts only after a successful `cad_mcp_start` (or when `cad_mcp_status`
// already reports `running: true`, which covers old hosts that auto-started
// the listener). The service itself is never auto-started by the plugin.

import { parseMcpStatus, type AgentMcpStatus } from './mcp-setup.ts';
import {
  startMcpLoop,
  type McpLoopHandle,
  type McpLoopHost,
  type McpLoopOptions,
} from './mcp-loop.ts';
import type { AgentInvoke, AgentSqlRunner } from './types.ts';

export type McpBusyAction = 'start' | 'stop' | null;

export interface McpRuntimeSnapshot {
  readonly status: AgentMcpStatus | null;
  readonly loading: boolean;
  readonly busy: McpBusyAction;
  readonly error: string | null;
}

export type McpLoopStarter = (host: McpLoopHost, options?: McpLoopOptions) => McpLoopHandle;

export interface McpRuntimeDeps {
  readonly invoke: AgentInvoke;
  readonly sql?: AgentSqlRunner;
  readonly startLoop?: McpLoopStarter;
  readonly onLoopError?: (message: string) => void;
}

export interface McpRuntime {
  subscribe(listener: () => void): () => void;
  getSnapshot(): McpRuntimeSnapshot;
  refresh(): Promise<AgentMcpStatus | null>;
  start(bindAddr: string, port: number): Promise<AgentMcpStatus | null>;
  stop(): Promise<AgentMcpStatus | null>;
  dispose(): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const INITIAL_SNAPSHOT: McpRuntimeSnapshot = Object.freeze({
  status: null,
  loading: false,
  busy: null,
  error: null,
});

const UNSUPPORTED_STATUS: AgentMcpStatus = Object.freeze({
  supported: false,
  running: false,
  url: null,
  bindAddr: null,
  port: null,
  diagnostics: Object.freeze(['unsupported-runtime: mcp']) as readonly string[],
});

export function createMcpRuntime(deps: McpRuntimeDeps): McpRuntime {
  const startLoop: McpLoopStarter = deps.startLoop ?? startMcpLoop;
  const onLoopError = deps.onLoopError ?? ((message: string) => {
    console.error(`[yacr] mcp bridge: ${message}`);
  });
  const listeners = new Set<() => void>();
  let snapshot: McpRuntimeSnapshot = INITIAL_SNAPSHOT;
  let loop: McpLoopHandle | null = null;
  let refreshing = false;
  let disposed = false;

  const emit = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A broken subscriber must not take down the bridge.
      }
    }
  };

  const update = (patch: Partial<McpRuntimeSnapshot>): void => {
    snapshot = { ...snapshot, ...patch };
    emit();
  };

  const stopLoop = (): void => {
    if (loop === null) return;
    const handle = loop;
    loop = null;
    handle.stop();
  };

  const ensureLoop = (): void => {
    if (disposed || loop !== null) return;
    const handle = startLoop(
      { invoke: deps.invoke, sql: deps.sql },
      { skipStatusCheck: true, onError: onLoopError },
    );
    loop = handle;
    void handle.done.then(() => {
      if (loop !== handle) return;
      loop = null;
      // The bridge ended on its own (e.g. the host stopped the service); read
      // the authoritative status again instead of keeping a stale "running".
      if (!disposed) void refresh();
    });
  };

  const applyStatus = (status: AgentMcpStatus): void => {
    if (!status.supported) {
      stopLoop();
      update({ status, error: null, loading: false });
      return;
    }
    if (status.running) ensureLoop();
    else stopLoop();
    update({ status, error: null, loading: false });
  };

  const refresh = async (): Promise<AgentMcpStatus | null> => {
    if (disposed) return null;
    if (refreshing || snapshot.busy !== null) return snapshot.status;
    refreshing = true;
    update({ loading: true });
    try {
      const raw = await deps.invoke<unknown>('cad_mcp_status');
      if (disposed) return null;
      const status = parseMcpStatus(raw);
      if (status === null) {
        update({ loading: false, error: 'mcp.invalid_status' });
        return null;
      }
      applyStatus(status);
      return status;
    } catch (error) {
      if (disposed) return null;
      const message = messageOf(error);
      if (message === 'unsupported-runtime: mcp' || message.startsWith('unsupported-runtime: mcp')) {
        stopLoop();
        update({ status: UNSUPPORTED_STATUS, error: null, loading: false });
        return UNSUPPORTED_STATUS;
      }
      update({ loading: false, error: message });
      return null;
    } finally {
      refreshing = false;
    }
  };

  const start = async (bindAddr: string, port: number): Promise<AgentMcpStatus | null> => {
    if (disposed || snapshot.busy !== null) return null;
    update({ busy: 'start', error: null });
    try {
      const raw = await deps.invoke<unknown>('cad_mcp_start', { bindAddr, port });
      if (disposed) return null;
      const status = parseMcpStatus(raw);
      if (status === null) {
        update({ busy: null, error: 'mcp.invalid_status' });
        return null;
      }
      if (!status.supported) {
        stopLoop();
        update({ busy: null, status, error: null });
        return status;
      }
      if (!status.running) {
        stopLoop();
        update({ busy: null, status, error: 'mcp.invalid_status' });
        return null;
      }
      ensureLoop();
      update({ busy: null, status, error: null });
      return status;
    } catch (error) {
      if (disposed) return null;
      update({ busy: null, error: messageOf(error) });
      return null;
    }
  };

  const stop = async (): Promise<AgentMcpStatus | null> => {
    if (disposed || snapshot.busy !== null) return null;
    update({ busy: 'stop', error: null });
    try {
      const raw = await deps.invoke<unknown>('cad_mcp_stop');
      if (disposed) return null;
      const status = parseMcpStatus(raw);
      if (status === null) {
        update({ busy: null, error: 'mcp.invalid_status' });
        return null;
      }
      if (!status.supported || !status.running) stopLoop();
      else ensureLoop();
      update({ busy: null, status, error: null });
      return status;
    } catch (error) {
      if (disposed) return null;
      update({ busy: null, error: messageOf(error) });
      return null;
    }
  };

  const dispose = (): void => {
    disposed = true;
    stopLoop();
  };

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    refresh,
    start,
    stop,
    dispose,
  };
}

export interface McpRuntimeHost {
  readonly invoke: AgentInvoke;
  readonly sql?: AgentSqlRunner;
}

let activeRuntime: McpRuntime | null = null;

/** (Re)configure the plugin-wide runtime at activation; disposes a previous one. */
export function configureMcpRuntime(host: McpRuntimeHost): McpRuntime {
  if (activeRuntime !== null) activeRuntime.dispose();
  activeRuntime = createMcpRuntime(host);
  return activeRuntime;
}

/** Return the active runtime, creating one for this host when needed (UI mount). */
export function ensureMcpRuntime(host: McpRuntimeHost): McpRuntime {
  if (activeRuntime === null) activeRuntime = createMcpRuntime(host);
  return activeRuntime;
}

export function getMcpRuntime(): McpRuntime | null {
  return activeRuntime;
}

/** Stop the polling loop on plugin deactivate. */
export function disposeMcpRuntime(): void {
  activeRuntime?.dispose();
  activeRuntime = null;
}
