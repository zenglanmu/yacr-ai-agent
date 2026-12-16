// The JavaScript `cad` object exposed to scripts run by `run_js_script`.
//
// The model writes JS code and orchestrates the host through these async
// methods instead of receiving one LLM tool per CAD operation. Domain tools
// (`domains/primitives.ts`, `domains/edit-tools.ts`, `domains/concept-tools.ts`)
// remain the single implementation; this module wraps them into camelCase
// methods and adds read/command helpers. Nothing here is a new write path: every
// method still goes through the same `CadDriver`/host wire calls.

import { driverFor } from './domains/primitives.ts';
import { CAD2D_DOMAIN } from './domains/cad2d.ts';
import { CONCEPT_DOMAIN } from './domains/concept.ts';
import { commandAllowedInDomain, type CommandAliasMap } from './domains/command-ownership.ts';
import { argsObject } from './domains/schema.ts';
import type {
  AgentDomainDefinition,
  AgentHostCapabilities,
  AgentToolContext,
  AgentToolResult,
  AgentToolSpec,
  JsonSchema,
} from './types.ts';
import { CORE_PACK } from './universal-tools.ts';

/** One callable script API method; every method returns a Promise. */
export type AgentScriptApi = Readonly<
  Record<string, (...args: unknown[]) => Promise<unknown>>
>;

/** Method documentation generated into the system prompt. */
export interface ScriptMethodInfo {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
}

const INSPECT_SCENE_INFO: ScriptMethodInfo = {
  name: 'inspectScene',
  description: 'Read a compact status/camera/outliner/layers/selection snapshot.',
  parameters: {
    type: 'object',
    properties: {
      entityLimit: { type: 'integer', minimum: 1, maximum: 1024, description: 'Max outliner rows (default 120).' },
    },
    additionalProperties: false,
  },
};

const LIST_TOOLS_INFO: ScriptMethodInfo = {
  name: 'listTools',
  description: 'List the script API methods exposed for the active domain (the same list the prompt shows). Pass { all: true } only when you explicitly need the complete cross-domain catalog.',
  parameters: {
    type: 'object',
    properties: {
      all: {
        type: 'boolean',
        description: 'Return every supported domain tool list instead of only the active domain.',
      },
    },
    additionalProperties: false,
  },
};

const COMMAND_INFO: ScriptMethodInfo = {
  name: 'command',
  description: 'Run one domain-allowed one-shot host command-line selector (string or { command: string }); rejects cross-domain/unknown commands.',
  parameters: {
    anyOf: [
      { type: 'string' },
      {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command'],
        additionalProperties: false,
      },
    ],
  },
};

const MANUAL_SPECS: readonly (ScriptMethodInfo & { readonly run: (context: AgentToolContext) => Promise<unknown> })[] = [
  {
    name: 'status',
    description: 'Read the current document/view snapshot (entityCount, error, selection, active tool, command log).',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: async context => {
      const snapshot = await driverFor(context).status();
      const { raw: _raw, ...summary } = snapshot;
      return summary;
    },
  },
  {
    name: 'outliner',
    description: 'Read the outliner snapshot: revision, total rows, truncated flag and rows with selectIds.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: async context => await driverFor(context).outliner(),
  },
  {
    name: 'layers',
    description: 'Read the layer table and active layer through cad_layers.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: async context => await driverFor(context).layers(),
  },
  {
    name: 'selection',
    description: 'Read the current selection entity ids as { ids: number[] }.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: async context => ({ ids: await driverFor(context).currentSelectionIds() }),
  },
  {
    name: 'entityIds',
    description: 'Read all selectable top-level entity ids currently in the outliner.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: async context => ({ ids: await driverFor(context).entityIds() }),
  },
];

function snakeToCamel(name: string): string {
  return name
    .split('_')
    .map((part, index) => index === 0 ? part : `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join('');
}

function parseToolText(result: AgentToolResult): unknown {
  try {
    return JSON.parse(result.text);
  } catch {
    return { text: result.text };
  }
}

/** Collect the domain's script API tool specs, deduplicated by method name. */
export function agentScriptTools(domain: AgentDomainDefinition): readonly AgentToolSpec[] {
  const byName = new Map<string, AgentToolSpec>();
  for (const pack of domain.packs) {
    for (const tool of pack.tools) {
      if (!byName.has(tool.name)) byName.set(tool.name, tool);
    }
  }
  return [...byName.values()];
}

/** Documentation lines for the system prompt, generated from the live specs. */
export function agentScriptMethodInfos(domain: AgentDomainDefinition): readonly ScriptMethodInfo[] {
  const infos: ScriptMethodInfo[] = [
    ...MANUAL_SPECS.map(({ name, description, parameters }) => ({ name, description, parameters })),
    INSPECT_SCENE_INFO,
    COMMAND_INFO,
  ];
  for (const tool of agentScriptTools(domain)) {
    infos.push({
      name: snakeToCamel(tool.name),
      description: tool.description,
      parameters: tool.parameters,
    });
  }
  return infos;
}

function schemaType(schema: unknown): string {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return 'any';
  const node = schema as Record<string, unknown>;
  if (Array.isArray(node['enum'])) {
    return node['enum'].map(value => JSON.stringify(value)).join(' | ');
  }
  if (Array.isArray(node['anyOf'])) {
    return node['anyOf'].map(schemaType).join(' | ');
  }
  if (Array.isArray(node['type'])) {
    return node['type'].join(' | ');
  }
  switch (node['type']) {
    case 'array': {
      const items = schemaType(node['items']);
      return items.includes(' | ') ? `(${items})[]` : `${items}[]`;
    }
    case 'object': {
      const properties = node['properties'];
      if (properties === null || typeof properties !== 'object' || Array.isArray(properties)) {
        return 'object';
      }
      const required = new Set(Array.isArray(node['required']) ? node['required'] as string[] : []);
      const parts = Object.entries(properties as Record<string, unknown>).map(([key, value]) =>
        `${key}${required.has(key) ? '' : '?'}: ${schemaType(value)}`);
      return `{ ${parts.join('; ')} }`;
    }
    case 'string':
    case 'number':
    case 'integer':
    case 'boolean':
    case 'null':
      return node['type'];
    default:
      return 'any';
  }
}

function shortDescription(description: string): string {
  const first = description.split(/\n|\.\s/)[0]?.trim() ?? description;
  return first.length > 240 ? `${first.slice(0, 237)}...` : first;
}

function toolCatalog(domain: AgentDomainDefinition): {
  readonly domain: string;
  readonly title: string;
  readonly tools: readonly { readonly name: string; readonly signature: string; readonly description: string }[];
} {
  return {
    domain: domain.id,
    title: domain.title,
    tools: agentScriptMethodInfos(domain).map(info => ({
      name: `cad.${info.name}`,
      signature: schemaType(info.parameters),
      description: shortDescription(info.description),
    })),
  };
}

/** Compact API reference for one application domain. */
export function describeAgentScriptApi(domain: AgentDomainDefinition): string {
  return agentScriptMethodInfos(domain)
    .map(info => `- cad.${info.name}(${schemaType(info.parameters)}) — ${shortDescription(info.description)}`)
    .join('\n');
}

function normalizedCommand(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}

function commandKeys(command: string, aliases?: CommandAliasMap): { normalized: string; target: string; base: string } {
  const normalized = normalizedCommand(command);
  const target = normalizedCommand(aliases?.get(normalized) ?? normalized);
  return { normalized, target, base: target.split(' ')[0] ?? target };
}

/**
 * Build the `cad` object for one script execution.
 *
 * `capabilities` (when present) enforces the same domain ownership and host
 * vocabulary rules the old generated command pack applied to `cad.command`.
 */
export function createAgentScriptApi(
  context: AgentToolContext,
  domain: AgentDomainDefinition,
  capabilities: AgentHostCapabilities = { commands: null, apiOperations: null },
): AgentScriptApi {
  const api: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const spec of MANUAL_SPECS) {
    api[spec.name] = async (...args: unknown[]) => {
      if (args.length > 1) throw new Error(`agent.invalid_args: cad.${spec.name} accepts one options object`);
      argsObject(args[0] ?? {});
      return await spec.run(context);
    };
  }
  api['listTools'] = async (...args: unknown[]) => {
    if (args.length > 1) throw new Error('agent.invalid_args: cad.listTools accepts one options object');
    const input = argsObject(args[0] ?? {});
    const all = input['all'];
    if (all !== undefined && typeof all !== 'boolean') {
      throw new Error('agent.invalid_args: all must be a boolean');
    }
    if (all === true) {
      return {
        scope: 'all',
        domains: [toolCatalog(CAD2D_DOMAIN), toolCatalog(CONCEPT_DOMAIN)],
      };
    }
    const catalog = toolCatalog(domain);
    return { scope: 'domain', ...catalog };
  };
  {
    const tool = CORE_PACK.tools.find(entry => entry.name === 'inspect_scene');
    api['inspectScene'] = async (...args: unknown[]) => {
      if (tool === undefined) throw new Error('agent.script_unknown_function: inspectScene');
      if (args.length > 1) throw new Error('agent.invalid_args: cad.inspectScene accepts one options object');
      const result = await tool.handler(argsObject(args[0] ?? {}), context);
      return parseToolText(result);
    };
  }
  api['command'] = async (...args: unknown[]) => {
    if (args.length > 1) throw new Error('agent.invalid_args: cad.command accepts one string or {command} object');
    const raw = args[0];
    const text = typeof raw === 'string'
      ? raw.trim()
      : (() => {
        const object = argsObject(raw);
        const value = object['command'];
        if (typeof value !== 'string' || value.trim() === '') {
          throw new Error('agent.invalid_args: command must be a non-empty string');
        }
        return value.trim();
      })();
    if (text === '' || text.length > 4096 || /[\r\n]/.test(text)) {
      throw new Error('agent.invalid_args: command must be one non-empty line');
    }
    const keys = commandKeys(text, capabilities.aliases);
    if (!commandAllowedInDomain(text, domain.id, capabilities.aliases)) {
      throw new Error(`agent.command_unavailable: ${text} is not allowed in the ${domain.id} domain`);
    }
    if (capabilities.commands !== null) {
      const vocabulary = new Set(capabilities.commands.map(normalizedCommand));
      if (!vocabulary.has(keys.normalized) && !vocabulary.has(keys.target) && !vocabulary.has(keys.base)) {
        throw new Error(`agent.unknown_command: ${text} is not in the host command vocabulary`);
      }
    }
    const driver = driverFor(context);
    const status = await driver.runCommand(text);
    return { ok: true, command: text, entityCount: status.entityCount, domain: status.domain, error: status.error };
  };

  for (const tool of agentScriptTools(domain)) {
    const method = snakeToCamel(tool.name);
    if (api[method] !== undefined) continue;
    api[method] = async (...args: unknown[]) => {
      if (args.length > 1) {
        throw new Error(`agent.invalid_args: cad.${method} accepts one options object`);
      }
      const input = argsObject(args[0] ?? {});
      const result = await tool.handler({ ...input }, context);
      return parseToolText(result);
    };
  }
  return Object.freeze(api);
}

/** Names of the callable script functions for one domain (used by tests/UI). */
export function agentScriptMethodNames(domain: AgentDomainDefinition): readonly string[] {
  return agentScriptMethodInfos(domain).map(info => info.name);
}
