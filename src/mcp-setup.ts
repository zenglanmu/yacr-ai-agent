// Pure MCP setup status parsing and config-snippet builders for the plugin
// setup guide. Kept free of React/DOM so the snippets are unit-testable.

export interface AgentMcpStatus {
  readonly supported: boolean;
  readonly url: string | null;
  readonly token: string | null;
  readonly discoveryPath: string | null;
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
  const token = optionalString(value['token']);
  const discoveryPath = optionalString(value['discoveryPath']);
  if (supported && (url === null || token === null)) return null;
  const diagnostics = Array.isArray(value['diagnostics'])
    ? value['diagnostics'].filter((line): line is string => typeof line === 'string')
    : [];
  return { supported, url, token, discoveryPath, diagnostics };
}

export interface McpSetupGuide {
  readonly exportCommand: string;
  readonly codexConfig: string;
  readonly opencodeConfig: string;
}

function shellDoubleQuoted(value: string): string {
  return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

/** Copy-paste setup snippets for the announced loopback endpoint. */
export function buildMcpSetupGuide(status: AgentMcpStatus): McpSetupGuide {
  const url = status.url ?? 'http://127.0.0.1:47653/mcp';
  const discovery = status.discoveryPath ?? '~/.config/yacr/mcp.json';
  return {
    exportCommand:
      `export YACR_MCP_TOKEN="$(python3 -c 'import json,sys; `
      + `print(json.load(open(sys.argv[1]))["token"])' ${shellDoubleQuoted(discovery)})"`,
    codexConfig: [
      '[mcp_servers.yacr]',
      `url = ${JSON.stringify(url)}`,
      'bearer_token_env_var = "YACR_MCP_TOKEN"',
    ].join('\n'),
    opencodeConfig: JSON.stringify({
      mcp: {
        servers: {
          yacr: {
            type: 'remote',
            url,
            oauth: false,
            headers: { Authorization: 'Bearer {env:YACR_MCP_TOKEN}' },
          },
        },
      },
    }, null, 2),
  };
}
