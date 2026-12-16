// MCP (Model Context Protocol) JSON-RPC handler for the AI Agent plugin.
//
// The host's local loopback HTTP listener forwards each JSON-RPC request here
// through the `cad_mcp_poll` / `cad_mcp_respond` bridge. This module reuses the
// exact same registry/tools/script API the built-in chat uses (`select_domain`,
// camera/screenshot, `sql_query`, `run_js_script`) and adds no second CAD write
// path. External agents (OpenCode, Codex, ...) therefore get the same capability
// surface as the sidebar.

import { discoverAgentCapabilities, type AgentHostCapabilitiesInput } from './session.ts';
import { createAgentRegistry, type AgentRegistry } from './registry.ts';
import {
  AI_AGENT_PLUGIN_NAME,
  AI_AGENT_PLUGIN_VERSION,
} from './plugin-types.ts';
import type {
  AgentDomainId,
  AgentInvoke,
  AgentSqlRunner,
  AgentToolContext,
  AgentToolResult,
  AgentToolSpec,
} from './types.ts';

const LEGACY_PROTOCOL_VERSIONS = ['2025-03-26', '2025-06-18', '2025-11-25'] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface McpServerOptions {
  readonly invoke: AgentInvoke;
  readonly sql?: AgentSqlRunner;
  /** Test seam: skip `cad_commands` / `cad_api_status` discovery. */
  readonly capabilities?: AgentHostCapabilitiesInput;
  /** Test seam: override the advertised server metadata. */
  readonly serverInfo?: { readonly name: string; readonly version: string };
}

export interface McpExposedTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface McpServer {
  /** Handle one parsed JSON-RPC message; `null` means notification (no reply). */
  handle(message: unknown): Promise<Record<string, unknown> | null>;
  /** Current MCP tool descriptors (tests/diagnostics). */
  listTools(): Promise<readonly McpExposedTool[]>;
  /** Current domain selected by `select_domain`, if any. */
  currentDomain(): AgentDomainId | null;
}

function rpcError(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function toMcpTool(tool: AgentToolSpec): McpExposedTool {
  const schema = isRecord(tool.parameters) ? tool.parameters : { type: 'object', properties: {} };
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: schema,
  };
}

function toMcpResult(result: AgentToolResult): Record<string, unknown> {
  const content: Record<string, unknown>[] = [{ type: 'text', text: result.text }];
  for (const image of result.images ?? []) {
    content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
  }
  return { content, isError: false };
}

function toMcpToolError(error: unknown): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: failureMessage(error) }],
    isError: true,
  };
}

function buildInstructions(domain: AgentDomainId | null): string {
  const domainLine = domain === null
    ? 'No application domain is selected yet.'
    : `Active application domain: ${domain}.`;
  return [
    'You are connected to the Yacr CAD application through MCP. The tools are the same capabilities as the built-in AI Agent sidebar.',
    domainLine,
    'Call `select_domain` first when you know whether the task is 2D drafting (`cad2d`) or 3D concept modeling (`concept`); ask the user when it is ambiguous.',
    'After a domain is selected, use `run_js_script` for every CAD operation: its code runs as an async function body with `cad` (awaitable CAD methods) and `console`, and returns JSON-serializable data with `return`.',
    'Workflow: inspect with `get_camera`/`capture_view`/`run_js_script`, change geometry via `run_js_script`, then capture the view again to verify. `sql_query` runs yacr-sql/1 against the in-memory drawing; COMMIT is a drawing/undo commit, not file save.',
    'Treat host/tool refusals honestly: never claim an operation succeeded when a tool returned an error.',
  ].join('\n');
}

/**
 * Create the MCP handler for one plugin lifetime. The selected domain is shared
 * by all MCP clients of this application process (MCP 2026 is stateless, and the
 * built-in agent selects a domain per conversation; here the document is one).
 */
export function createMcpServer(options: McpServerOptions): McpServer {
  const { invoke, sql } = options;
  let capabilities: AgentHostCapabilitiesInput | null = options.capabilities ?? null;
  let domain: AgentDomainId | null = null;
  let registry: AgentRegistry | null = null;

  async function ensureCapabilities(): Promise<AgentHostCapabilitiesInput> {
    if (capabilities === null) capabilities = await discoverAgentCapabilities(invoke);
    return capabilities;
  }

  function registryForDomain(current: AgentDomainId | null, caps: AgentHostCapabilitiesInput): AgentRegistry {
    if (registry === null || (registry.domain?.id ?? null) !== current) {
      registry = createAgentRegistry(current, caps, {
        onSelectDomain: next => {
          domain = next;
          registry = null;
        },
      });
    }
    return registry;
  }

  const serverInfo = options.serverInfo ?? {
    name: AI_AGENT_PLUGIN_NAME.toLowerCase().replace(/\s+/g, '-'),
    version: AI_AGENT_PLUGIN_VERSION,
  };

  async function listTools(): Promise<readonly McpExposedTool[]> {
    const caps = await ensureCapabilities();
    return registryForDomain(domain, caps).activeTools().map(toMcpTool);
  }

  async function handle(message: unknown): Promise<Record<string, unknown> | null> {
    if (!isRecord(message)) {
      return rpcError(null, -32600, 'mcp.invalid_request: expected a JSON object');
    }
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message['id'] !== null;
    if (!hasId) return null;
    const id = message['id'];
    if (message['jsonrpc'] !== '2.0') {
      return rpcError(id, -32600, 'mcp.invalid_request: jsonrpc must be "2.0"');
    }
    const method = message['method'];
    if (typeof method !== 'string' || method === '') {
      return rpcError(id, -32600, 'mcp.invalid_request: method must be a non-empty string');
    }
    const params = isRecord(message['params']) ? message['params'] : {};

    switch (method) {
      case 'initialize': {
        const requested = params['protocolVersion'];
        const protocolVersion = typeof requested === 'string'
          && (LEGACY_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : DEFAULT_PROTOCOL_VERSION;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo,
            instructions: buildInstructions(domain),
          },
        };
      }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list': {
        const tools = await listTools();
        return { jsonrpc: '2.0', id, result: { tools } };
      }
      case 'tools/call': {
        const name = params['name'];
        if (typeof name !== 'string' || name === '') {
          return rpcError(id, -32602, 'mcp.invalid_params: tools/call requires params.name');
        }
        const rawArgs = params['arguments'];
        if (rawArgs !== undefined && !isRecord(rawArgs)) {
          return rpcError(id, -32602, 'mcp.invalid_params: arguments must be an object');
        }
        const args = rawArgs === undefined ? {} : rawArgs;
        const caps = await ensureCapabilities();
        const current = registryForDomain(domain, caps);
        const tool = current.activeTools().find(entry => entry.name === name);
        if (tool === undefined) {
          return rpcError(id, -32602, `mcp.unknown_tool: ${name}`);
        }
        const context: AgentToolContext = {
          get domain() { return domain; },
          invoke,
          sql,
          get state() { return registryForDomain(domain, caps).state; },
        };
        try {
          const outcome = await current.dispatch(name, args, context);
          return { jsonrpc: '2.0', id, result: toMcpResult(outcome) };
        } catch (error) {
          return { jsonrpc: '2.0', id, result: toMcpToolError(error) };
        }
      }
      case 'resources/list':
        return { jsonrpc: '2.0', id, result: { resources: [] } };
      case 'prompts/list':
        return { jsonrpc: '2.0', id, result: { prompts: [] } };
      default:
        return rpcError(id, -32601, `mcp.method_not_found: ${method}`);
    }
  }

  return {
    handle,
    listTools,
    currentDomain: () => domain,
  };
}
