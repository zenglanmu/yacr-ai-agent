// Pure MCP setup status parsing and config-snippet builders for the plugin
// setup guide. Kept free of React/DOM so the snippets are unit-testable.

export interface AgentMcpStatus {
  readonly supported: boolean;
  readonly url: string | null;
  readonly diagnostics: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Strictly parse `cad_mcp_status`; malformed payloads return `null`. */
export function parseMcpSetupStatus(value: unknown): AgentMcpStatus | null {
  if (!isRecord(value) || typeof value['supported'] !== 'boolean') return null;
  const supported = value['supported'];
  const url = optionalString(value['url']);
  if (supported && url === null) return null;
  const diagnostics = Array.isArray(value['diagnostics'])
    ? value['diagnostics'].filter((line): line is string => typeof line === 'string')
    : [];
  return { supported, url, diagnostics };
}

export interface McpSetupGuide {
  readonly codexConfig: string;
  readonly opencodeConfig: string;
}

/** Copy-paste setup snippets for the announced loopback endpoint (no token). */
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
