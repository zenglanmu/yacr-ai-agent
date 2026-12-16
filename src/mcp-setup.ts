// Pure MCP status parsing, bind-address checks and copy-paste prompt builders
// for the plugin's MCP service panel. Kept free of React so every helper is
// unit-testable under Node's type stripping.

export const DEFAULT_MCP_BIND = '127.0.0.1';
export const DEFAULT_MCP_PORT = 47653;

export interface AgentMcpStatus {
  readonly supported: boolean;
  readonly running: boolean;
  readonly url: string | null;
  readonly bindAddr: string | null;
  readonly port: number | null;
  readonly diagnostics: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function optionalPort(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535
    ? value
    : null;
}

/**
 * Parse `cad_mcp_status`. Supports the current frame
 * `{supported, running, url, bindAddr, port, diagnostics}` and infers
 * `running` for older hosts that only returned `{supported, url}` (those hosts
 * auto-started the listener, so a URL meant it was running).
 */
export function parseMcpStatus(value: unknown): AgentMcpStatus | null {
  if (!isRecord(value) || typeof value['supported'] !== 'boolean') return null;
  const supported = value['supported'];
  const url = optionalString(value['url']);
  const bindAddr = optionalString(value['bindAddr']);
  const port = optionalPort(value['port']);
  const diagnostics = Array.isArray(value['diagnostics'])
    ? value['diagnostics'].filter((line): line is string => typeof line === 'string')
    : [];
  let running: boolean;
  if (typeof value['running'] === 'boolean') {
    running = value['running'];
  } else {
    running = supported && url !== null;
  }
  if (!supported) {
    return { supported: false, running: false, url: null, bindAddr: null, port: null, diagnostics };
  }
  if (running && url === null) return null;
  if (!running) {
    return { supported: true, running: false, url: null, bindAddr, port, diagnostics };
  }
  return { supported: true, running: true, url, bindAddr, port, diagnostics };
}

/** Backwards-compatible name for callers/tests written before the start/stop UI. */
export const parseMcpSetupStatus = parseMcpStatus;

function isIpv4Octet(part: string): boolean {
  if (!/^\d{1,3}$/.test(part)) return false;
  return Number(part) <= 255;
}

/**
 * True when a listen address only accepts local connections:
 * `localhost`, `::1`, `127.0.0.0/8`, bracketed IPv6 forms and IPv4-mapped
 * loopback. Everything else (e.g. `0.0.0.0`, `::`, a LAN IP) is treated as
 * externally reachable.
 */
export function isLoopbackBind(bind: string): boolean {
  let host = bind.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host === '') return false;
  if (host === 'localhost' || host === '::1') return true;
  if (host === '0:0:0:0:0:0:0:1' || host === '::ffff:127.0.0.1') return true;
  if (host.startsWith('::ffff:127.')) {
    const mapped = host.slice('::ffff:'.length);
    return isIpv4Loopback(mapped);
  }
  return isIpv4Loopback(host);
}

function isIpv4Loopback(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  if (!parts.every(isIpv4Octet)) return false;
  return parts[0] === '127';
}

function endpointHost(url: string | null): string | null {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}

/** Whether the announced MCP endpoint is reachable only from this machine. */
export function isMcpEndpointLoopback(status: AgentMcpStatus): boolean {
  if (status.bindAddr !== null) return isLoopbackBind(status.bindAddr);
  const host = endpointHost(status.url);
  return host === null ? true : isLoopbackBind(host);
}

function endpointUrl(status: AgentMcpStatus): string {
  if (status.url !== null) return status.url;
  const bind = status.bindAddr ?? DEFAULT_MCP_BIND;
  const host = bind.includes(':') && !bind.startsWith('[') ? `[${bind}]` : bind;
  return `http://${host}:${status.port ?? DEFAULT_MCP_PORT}/mcp`;
}

/**
 * One paragraph the user can paste into any MCP-capable AI tool so that tool
 * configures the `yacr` server and verifies it. Contains no local paths and no
 * credentials (the service is tokenless).
 */
export function buildMcpAgentPrompt(status: AgentMcpStatus): string {
  const url = endpointUrl(status);
  const bind = status.bindAddr ?? '127.0.0.1';
  const loopback = isMcpEndpointLoopback(status);
  const reachability = loopback
    ? `It needs no token or authentication, and it listens only on ${bind}, so this AI tool must run on the same machine as Yacr.`
    : `It needs no token or authentication, but it listens on the non-loopback address ${bind}, so other machines on the network may be able to reach it; only use it on a trusted network, since anyone who can reach this address may control Yacr, read drawings, and run CAD scripts.`;
  return [
    'Please add or update an MCP server named `yacr` in this AI tool using the Streamable HTTP transport.',
    `The endpoint is ${url} (send JSON-RPC requests with HTTP POST to /mcp).`,
    reachability,
    'After adding the server, verify the connection by calling tools/list and confirm that the yacr tools are available (select_domain, get_camera, set_camera, standard_view, capture_view, sql_query, run_js_script).',
    'Do not copy or expose local absolute file paths or secrets beyond what is strictly needed for this configuration.',
  ].join(' ');
}

/** Copy text to the clipboard, falling back to a temporary textarea + execCommand. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (nav !== null && nav.clipboard !== undefined && typeof nav.clipboard.writeText === 'function') {
    try {
      await nav.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to the legacy path
    }
  }
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return false;
  let area: HTMLTextAreaElement | null = null;
  try {
    area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
    return ok === true;
  } catch {
    return false;
  } finally {
    if (area !== null && area.parentNode !== null) area.parentNode.removeChild(area);
  }
}

/**
 * Translate the stable host error codes of `cad_mcp_start`/`cad_mcp_stop` into
 * localized copy while preserving the raw detail suffix.
 */
export function describeMcpError(message: string, t: (key: string) => string): string {
  const known: readonly (readonly [string, string])[] = [
    ['unsupported-runtime: mcp', 'agent.mcp.status.unsupported_body'],
    ['mcp.invalid_bind', 'agent.mcp.error.invalid_bind'],
    ['mcp.already_running', 'agent.mcp.error.already_running'],
    ['mcp.bind_failed', 'agent.mcp.error.bind_failed'],
    ['mcp.invalid_status', 'agent.mcp.error.status'],
  ];
  for (const [prefix, key] of known) {
    if (message === prefix || message.startsWith(`${prefix}:`) || message.startsWith(`${prefix} `)) {
      const detail = message.slice(prefix.length).replace(/^:\s*/, '').trim();
      const base = t(key);
      return detail === '' ? base : `${base} (${detail})`;
    }
  }
  return message;
}

export interface McpSetupGuide {
  readonly codexConfig: string;
  readonly opencodeConfig: string;
}

/** Legacy copy-paste config snippets; kept as pure helpers for callers/tests. */
export function buildMcpSetupGuide(status: AgentMcpStatus): McpSetupGuide {
  const url = status.url ?? 'http://127.0.0.1:47653/mcp';
  return {
    codexConfig: [
      '[mcp_servers.yacr]',
      `url = ${JSON.stringify(url)}`,
    ].join('\n'),
    opencodeConfig: JSON.stringify({
      mcp: {
        servers: {
          yacr: {
            type: 'remote',
            url,
            oauth: false,
          },
        },
      },
    }, null, 2),
  };
}
