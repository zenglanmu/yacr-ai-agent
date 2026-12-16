// Plugin-side MCP bridge loop.
//
// The native host owns the loopback Streamable HTTP listener and queues each
// JSON-RPC request for the WebView plugin. This loop long-polls
// `cad_mcp_poll`, runs the request through `createMcpServer` (same tools as the
// sidebar), and sends the response back with `cad_mcp_respond`. It only starts
// when `cad_mcp_status` reports `supported: true`, so carriers without the
// listener (Web viewer, unsupported hosts) stay silent instead of retrying.

import { createMcpServer } from './mcp-server.ts';
import { parseMcpStatus } from './mcp-setup.ts';
import type { AgentInvoke, AgentSqlRunner } from './types.ts';
import type { AgentHostCapabilitiesInput } from './session.ts';

export interface McpLoopHost {
  readonly invoke: AgentInvoke;
  readonly sql?: AgentSqlRunner;
}

export interface McpLoopOptions {
  readonly waitMs?: number;
  readonly retryDelayMs?: number;
  readonly capabilities?: AgentHostCapabilitiesInput;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly onError?: (message: string) => void;
  /**
   * Skip the initial `cad_mcp_status` check when the caller already knows the
   * service is running (e.g. right after a successful `cad_mcp_start`).
   */
  readonly skipStatusCheck?: boolean;
}

export interface McpLoopHandle {
  stop(): void;
  readonly done: Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise(resolve => { setTimeout(resolve, ms); });

/**
 * Start the polling loop. `done` resolves when the loop exits (unsupported
 * carrier, plugin unloaded, or `stop()`); polling errors are surfaced through
 * `onError` and retried unless the host explicitly refuses the capability.
 */
export function startMcpLoop(host: McpLoopHost, options: McpLoopOptions = {}): McpLoopHandle {
  const waitMs = options.waitMs ?? 20_000;
  const retryDelayMs = options.retryDelayMs ?? 1_000;
  const sleep = options.sleep ?? defaultSleep;
  const report = options.onError ?? ((message: string) => {
    console.error(`[yacr] mcp bridge: ${message}`);
  });
  let stopped = false;

  const done = (async () => {
    if (options.skipStatusCheck !== true) {
      let rawStatus: unknown;
      try {
        rawStatus = await host.invoke<unknown>('cad_mcp_status');
      } catch {
        // A host without the MCP command (older build / browser) is not an error.
        return;
      }
      const status = parseMcpStatus(rawStatus);
      if (status === null || !status.supported || !status.running) return;
    }
    const server = createMcpServer({
      invoke: host.invoke,
      sql: host.sql,
      capabilities: options.capabilities,
    });
    while (!stopped) {
      let pendingRaw: unknown;
      try {
        pendingRaw = await host.invoke<unknown>('cad_mcp_poll', { waitMs });
      } catch (error) {
        if (stopped) break;
        const message = messageOf(error);
        if (message.startsWith('unsupported-runtime') || message.startsWith('mcp.stopped')) {
          break;
        }
        report(message);
        await sleep(retryDelayMs);
        continue;
      }
      if (stopped) break;
      if (pendingRaw === null || pendingRaw === undefined) continue;
      if (!isRecord(pendingRaw) || typeof pendingRaw['id'] !== 'number'
        || typeof pendingRaw['request'] !== 'string') {
        report('mcp.invalid_poll_entry');
        continue;
      }
      const requestId = pendingRaw['id'];
      const requestText = pendingRaw['request'];
      let responseText: string | null = null;
      try {
        const parsed: unknown = JSON.parse(requestText);
        const response = await server.handle(parsed);
        if (response !== null) responseText = JSON.stringify(response);
      } catch (error) {
        let id: unknown = null;
        try {
          const parsed: unknown = JSON.parse(requestText);
          if (isRecord(parsed) && 'id' in parsed) id = parsed['id'];
        } catch {
          // id stays null
        }
        responseText = JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: `mcp.internal_error: ${messageOf(error)}` },
        });
      }
      if (responseText !== null) {
        try {
          await host.invoke('cad_mcp_respond', { id: requestId, response: responseText });
        } catch (error) {
          if (!stopped) report(messageOf(error));
        }
      }
    }
  })().catch(error => {
    if (!stopped) report(messageOf(error));
  });

  return {
    stop: () => { stopped = true; },
    done,
  };
}
