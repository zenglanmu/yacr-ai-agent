// Worker-backed execution for `run_js_script`.
//
// The model's code is embedded into a Blob worker source (no `eval`/`new
// Function`, so the WebView CSP stays free of `unsafe-eval`). The worker has
// no DOM/Tauri access: it receives a `cad` proxy whose every method sends one
// RPC call to the main thread, where the plugin's async script API runs against
// the real host. A timeout or abort terminates the worker, so a runaway sync
// loop cannot freeze the UI.

export type ScriptApi = Readonly<Record<string, (...args: unknown[]) => Promise<unknown>>>;

export interface ScriptWorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  addEventListener(type: string, listener: (event: any) => void): void;
}

export type ScriptWorkerFactory = (source: string) => ScriptWorkerLike;

export interface RunAgentScriptOptions {
  readonly code: string;
  readonly api: ScriptApi;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** Injectable for tests; production uses a Blob Worker. */
  readonly workerFactory?: ScriptWorkerFactory;
}

export interface AgentScriptOutcome {
  readonly result: unknown;
  readonly console: readonly string[];
  readonly durationMs: number;
}

export const SCRIPT_TIMEOUT_MS = 60_000;
const MAX_CONSOLE_LINES = 100;
const MAX_CONSOLE_LINE_CHARS = 2000;
const MAX_SCRIPT_CHARS = 64 * 1024;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** Static worker prologue: RPC bridge, console capture and `cad` proxy. */
const WORKER_PREFIX = `'use strict';
var __yacr_pending = new Map();
var __yacr_next_id = 0;
var __yacr_logs = [];
var __yacr_log_count = 0;
function __yacr_format(value) {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (typeof value === 'undefined') return 'undefined';
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  try {
    var text = JSON.stringify(value);
    return typeof text === 'string' ? text : String(value);
  } catch (error) {
    return String(value);
  }
}
function __yacr_log(level, args) {
  __yacr_log_count += 1;
  if (__yacr_logs.length >= ${MAX_CONSOLE_LINES}) return;
  var line = level + ': ' + Array.prototype.map.call(args, __yacr_format).join(' ');
  if (line.length > ${MAX_CONSOLE_LINE_CHARS}) line = line.slice(0, ${MAX_CONSOLE_LINE_CHARS}) + '...';
  __yacr_logs.push(line);
}
var __yacr_console = {
  log: function () { __yacr_log('log', arguments); },
  info: function () { __yacr_log('info', arguments); },
  warn: function () { __yacr_log('warn', arguments); },
  error: function () { __yacr_log('error', arguments); },
};
var __yacr_cad = new Proxy({}, {
  get: function (_target, prop) {
    if (typeof prop !== 'string' || prop === 'then') return undefined;
    return function () {
      var args = Array.prototype.slice.call(arguments);
      var id = __yacr_next_id;
      __yacr_next_id += 1;
      return new Promise(function (resolve, reject) {
        __yacr_pending.set(id, { resolve: resolve, reject: reject });
        try {
          self.postMessage({ type: 'call', id: id, method: prop, args: args });
        } catch (error) {
          __yacr_pending.delete(id);
          reject(new Error('agent.script_bad_args: ' + (error && error.message ? error.message : String(error))));
        }
      });
    };
  },
});
self.onmessage = function (event) {
  var message = event && event.data;
  if (!message || message.type !== 'result') return;
  var pending = __yacr_pending.get(message.id);
  if (!pending) return;
  __yacr_pending.delete(message.id);
  if (message.ok === true) pending.resolve(message.value);
  else pending.reject(new Error(typeof message.error === 'string' ? message.error : 'agent.script_error'));
};
async function __yacr_run(cad, console) {
`;

const WORKER_SUFFIX = `
}
__yacr_run(__yacr_cad, __yacr_console).then(function (value) {
  try {
    self.postMessage({
      type: 'done',
      ok: true,
      value: value,
      console: __yacr_logs,
      truncatedConsole: __yacr_log_count > __yacr_logs.length,
    });
  } catch (error) {
    self.postMessage({
      type: 'done',
      ok: false,
      error: 'agent.script_unserializable: ' + (error && error.message ? error.message : String(error)),
      console: __yacr_logs,
    });
  }
}, function (error) {
  self.postMessage({
    type: 'done',
    ok: false,
    error: 'agent.script_error: ' + (error && error.message ? error.message : String(error)),
    console: __yacr_logs,
  });
});
`;

function defaultWorkerFactory(source: string): ScriptWorkerLike {
  if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    throw new Error('unsupported-runtime: agent.scriptWorker');
  }
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const worker = new Worker(url);
  return {
    postMessage: (message: unknown) => worker.postMessage(message),
    addEventListener: (type: string, listener: (event: any) => void) =>
      worker.addEventListener(type, listener as EventListener),
    terminate: () => {
      try {
        worker.terminate();
      } finally {
        URL.revokeObjectURL(url);
      }
    },
  };
}

function errorWithConsole(message: string, consoleLines: readonly string[]): Error {
  const suffix = consoleLines.length === 0 ? '' : `\nconsole:\n${consoleLines.slice(-20).join('\n')}`;
  return new Error(`${message}${suffix}`);
}

/**
 * Execute one model-written script in a worker and resolve with its return
 * value, console output and duration. Rejects on syntax/runtime errors,
 * timeout, abort or a missing Worker runtime (explicit refusal).
 */
export function runAgentScript(options: RunAgentScriptOptions): Promise<AgentScriptOutcome> {
  const { code, api, signal } = options;
  if (typeof code !== 'string' || code.trim() === '') {
    return Promise.reject(new Error('agent.invalid_args: code must be a non-empty string'));
  }
  if (code.length > MAX_SCRIPT_CHARS) {
    return Promise.reject(new Error(`agent.invalid_args: code exceeds ${MAX_SCRIPT_CHARS} characters`));
  }
  if (signal?.aborted) return Promise.reject(new Error('agent.aborted'));
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? SCRIPT_TIMEOUT_MS));
  const source = `${WORKER_PREFIX}${code}\n${WORKER_SUFFIX}`;
  const started = Date.now();

  return new Promise<AgentScriptOutcome>((resolve, reject) => {
    let settled = false;
    let worker: ScriptWorkerLike;
    try {
      worker = (options.workerFactory ?? defaultWorkerFactory)(source);
    } catch (error) {
      reject(new Error(messageOf(error)));
      return;
    }

    const cleanup = (): void => {
      clearTimeout(timer);
      if (signal !== undefined) signal.removeEventListener('abort', onAbort);
      try { worker.terminate(); } catch { /* worker already gone */ }
    };
    const finishError = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const finishOk = (value: unknown, consoleLines: readonly string[]): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ result: value, console: consoleLines, durationMs: Date.now() - started });
    };
    const onAbort = (): void => { finishError(new Error('agent.aborted')); };
    const timer = setTimeout(() => {
      finishError(new Error(`agent.script_timeout: stopped after ${timeoutMs} ms`));
    }, timeoutMs);
    if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true });

    worker.addEventListener('message', (event: { readonly data?: unknown }) => {
      const message = event?.data;
      if (message === null || typeof message !== 'object') return;
      const data = message as Record<string, unknown>;
      if (data['type'] === 'call') {
        const id = data['id'];
        const method = data['method'];
        const args = Array.isArray(data['args']) ? data['args'] : [];
        if (typeof id !== 'number' || typeof method !== 'string') return;
        const fn = api[method];
        if (typeof fn !== 'function') {
          try {
            worker.postMessage({ type: 'result', id, ok: false, error: `agent.script_unknown_function: cad.${method}` });
          } catch { /* worker gone */ }
          return;
        }
        Promise.resolve()
          .then(() => fn(...args))
          .then(
            value => {
              try {
                worker.postMessage({ type: 'result', id, ok: true, value });
              } catch (error) {
                try {
                  worker.postMessage({ type: 'result', id, ok: false, error: `agent.script_unserializable: ${messageOf(error)}` });
                } catch { /* worker gone */ }
              }
            },
            error => {
              try {
                worker.postMessage({ type: 'result', id, ok: false, error: messageOf(error) });
              } catch { /* worker gone */ }
            },
          );
        return;
      }
      if (data['type'] === 'done') {
        const consoleLines = Array.isArray(data['console'])
          ? data['console'].filter((line): line is string => typeof line === 'string')
          : [];
        if (data['ok'] === true) {
          finishOk(data['value'] ?? null, consoleLines);
        } else {
          const raw = String(data['error'] ?? 'script failed');
          const message = raw.startsWith('agent.') ? raw : `agent.script_error: ${raw}`;
          finishError(errorWithConsole(message, consoleLines));
        }
      }
    });
    worker.addEventListener('error', (event: { readonly message?: unknown; readonly error?: unknown }) => {
      const detail = typeof event?.message === 'string'
        ? event.message
        : messageOf(event?.error ?? 'worker error');
      const prefix = /syntax/i.test(detail) ? 'agent.script_syntax' : 'agent.script_error';
      finishError(new Error(`${prefix}: ${detail}`));
    });
  });
}
