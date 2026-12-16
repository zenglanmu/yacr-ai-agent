// Tool registry for one application domain.
//
// The model-facing tool surface is deliberately small: camera/view screenshot
// tools, the dedicated `sql_query` tool, and one `run_js_script` code-execution
// tool. Every other CAD operation is an async method on the script `cad` object
// (see `script-api.ts`); no per-operation LLM tool schemas are registered.

import { CAD2D_DOMAIN } from './domains/cad2d.ts';
import { CONCEPT_DOMAIN } from './domains/concept.ts';
import { describeAgentScriptApi, agentScriptMethodNames } from './script-api.ts';
import { createRunScriptTool } from './script-tool.ts';
import { createSqlQueryTool } from './sql-tool.ts';
import { CORE_PACK } from './universal-tools.ts';
import type {
  AgentDomainDefinition,
  AgentDomainId,
  AgentHostCapabilities,
  AgentToolContext,
  AgentToolResult,
  AgentToolSpec,
  AgentToolState,
} from './types.ts';

export interface AgentRegistry {
  readonly domain: AgentDomainDefinition | null;
  readonly state: AgentToolState;
  /** The current system prompt assembled from the domain and script API. */
  buildSystemPrompt(): string;
  /** Active model-callable tools (domain selector, camera/screenshot, SQL, JS script runner). */
  activeTools(): readonly AgentToolSpec[];
  /** Execute one active tool by name. */
  dispatch(
    name: string,
    args: Readonly<Record<string, unknown>>,
    context: AgentToolContext,
  ): Promise<AgentToolResult>;
}

export interface AgentRegistryOptions {
  /** Conversation callback used by the `select_domain` tool. */
  readonly onSelectDomain?: (domain: AgentDomainId) => void | Promise<void>;
}

/** The static domain profile for an id. */
export function agentDomainDefinition(id: AgentDomainId): AgentDomainDefinition {
  return id === 'cad2d' ? CAD2D_DOMAIN : CONCEPT_DOMAIN;
}

/** Every supported domain, in the order the UI/registry exposes them. */
export const AGENT_DOMAINS: readonly AgentDomainDefinition[] = Object.freeze([
  CAD2D_DOMAIN,
  CONCEPT_DOMAIN,
]);

/** Whether this build has an agent profile for `domain`. */
export function isAgentDomain(domain: unknown): domain is AgentDomainId {
  return domain === 'cad2d' || domain === 'concept';
}

/** Fresh session state (kept for UI snapshot compatibility). */
export function createAgentToolState(): AgentToolState {
  return {
    loadedPacks: new Set(['script']),
    loadedSkills: new Set<string>(),
  };
}

const CAMERA_TOOL_NAMES: readonly string[] = Object.freeze([
  'get_camera',
  'set_camera',
  'standard_view',
  'capture_view',
]);

function cameraTools(): readonly AgentToolSpec[] {
  return CORE_PACK.tools.filter(tool => CAMERA_TOOL_NAMES.includes(tool.name));
}

function createSelectDomainTool(
  onSelectDomain?: (domain: AgentDomainId) => void | Promise<void>,
): AgentToolSpec {
  return {
    name: 'select_domain',
    description:
      'Select the active application domain for this conversation: `cad2d` for 2D CAD drafting '
      + '(drawing/editing geometry, layers, dimensions) or `concept` for 3D concept modeling '
      + '(massing, extrusions, booleans, materials, scenes). Determine the domain from the user\'s '
      + 'request, not from the current application UI. If the request is ambiguous, ask the user '
      + 'to choose between the two modes before calling this tool.',
    parameters: {
      type: 'object',
      properties: {
        domain: {
          type: 'string',
          enum: ['cad2d', 'concept'],
          description: 'The application domain chosen for this conversation.',
        },
        reason: {
          type: 'string',
          description: 'Optional short reason for the choice, shown to the user.',
        },
      },
      required: ['domain'],
      additionalProperties: false,
    },
    handler: async (rawArgs) => {
      const id = rawArgs['domain'];
      if (id !== 'cad2d' && id !== 'concept') {
        throw new Error('agent.invalid_args: domain must be "cad2d" or "concept"');
      }
      if (onSelectDomain === undefined) {
        throw new Error('agent.domain_selector_unavailable: this registry has no domain switch');
      }
      await onSelectDomain(id);
      const chosen = agentDomainDefinition(id);
      return {
        text: `Application domain selected: ${chosen.id} (${chosen.title}).`,
        details: { domain: chosen.id, title: chosen.title },
      };
    },
  };
}

/**
 * Build the registry for one application domain, or for the undecided state
 * (`null`) where the model guides the user to choose a domain from the request.
 *
 * The script API is domain-aware: `cad2d` exposes draw/edit/layer methods,
 * `concept` additionally exposes massing/presentation methods. `cad.command`
 * enforces the same host-vocabulary/domain ownership as the old generated
 * command pack.
 */
export function createAgentRegistry(
  domainId: AgentDomainId | null,
  capabilities: AgentHostCapabilities = { commands: null, apiOperations: null },
  options: AgentRegistryOptions = {},
): AgentRegistry {
  const domain = domainId === null ? null : agentDomainDefinition(domainId);
  const state = createAgentToolState();
  const tools: readonly AgentToolSpec[] = Object.freeze([
    createSelectDomainTool(options.onSelectDomain),
    ...cameraTools(),
    createSqlQueryTool(),
    createRunScriptTool(domain, capabilities),
  ]);

  const activeTools = (): readonly AgentToolSpec[] => tools;

  const buildSystemPrompt = (): string => {
    const lines: string[] = [
      'You are an AI CAD agent embedded in the Yacr application.',
    ];
    if (domain === null) {
      lines.push(
        'Active application domain: not selected yet.',
        'Do not read or rely on the current application UI configuration or its domain; determine the domain from the user\'s request together with the user.',
        '',
        '## Application domains',
        '- `cad2d` — 2D CAD drafting: draw/edit 2D geometry, layers, dimensions, annotations.',
        '- `concept` — Concept modeling: simplified 3D massing, extrusions, booleans, materials and scenes.',
        '',
        '## How to choose',
        '- If the user\'s request clearly fits one domain, call `select_domain` with that id, briefly tell the user which mode you selected, then continue. After `select_domain` the domain\'s `cad` script API becomes available in the system prompt on the next step.',
        '- If the request is ambiguous or could fit both domains (for example "draw a house" could be a 2D plan or a 3D massing), do not guess and do not run CAD operations yet. Ask the user one concise question describing the two options and wait for their answer.',
        '',
        '## Available tools',
        'Only the tools declared in this request are callable:',
        '- `select_domain`: choose and switch the active application domain for this conversation.',
        '- `get_camera` / `set_camera` / `standard_view` / `capture_view`: inspect and place the camera and view the drawing as PNG screenshots.',
        '- `sql_query`: run `yacr-sql/1` SQL (SELECT, catalog discovery, and staged writes; COMMIT is a drawing commit/undo step, not file save).',
        '- `run_js_script`: write and run JavaScript for CAD operations after a domain is selected.',
        '',
        '## Working rules',
        '- Never infer the mode from the current application domain shown in the UI; ask or decide from the user\'s request.',
        '- Use `select_domain` when the mode is clear; ask the user to choose when it is not.',
        '- Inspect tool results and host refusals; never claim an operation succeeded when a tool or script returned an error.',
        '- Keep final answers concise and in the user\'s language, stating assumptions honestly.',
      );
      return lines.join('\n');
    }
    lines.push(
      `Active application domain: ${domain.title} (${domain.id}).`,
      'The domain was determined from this conversation, not from the current application UI configuration. If the user\'s request clearly belongs to the other domain (`cad2d` or `concept`), confirm with the user and call `select_domain` to switch.',
      domain.instructions,
      '',
      '## Available tools',
      'Only the tools declared in this request are callable. Camera/view screenshot tools:',
      '- `select_domain`: switch the active application domain when the user asks for the other mode.',
      '- `get_camera` / `set_camera` / `standard_view` / `capture_view`: inspect and place the camera and view the drawing as PNG screenshots.',
      '- `sql_query`: run `yacr-sql/1` SQL (SELECT, catalog discovery, and staged writes; COMMIT is a drawing commit/undo step, not file save).',
      '- `run_js_script`: write and run JavaScript for every other CAD operation (drawing, editing, layers, concept massing/presentation, one-shot commands).',
      '',
      `## \`cad\` script API exposed for ${domain.id} (only these methods are callable)`,
      'Code passed to `run_js_script` runs as the body of an async function with `cad` and `console`; use `return` to return JSON-serializable data. Every `cad.*` method returns a Promise; object arguments are shown below (`key?` = optional).',
      describeAgentScriptApi(domain),
      '',
      'Example:',
      '```js',
      'const rect = await cad.drawRectangle({ origin: [0, 0], width: 10, height: 5 });',
      'const snap = await cad.status();',
      'return { rect, entityCount: snap.entityCount };',
      '```',
      '',
      '## Working rules',
      '- Work in the active application domain only; `cad` exposes only the listed methods for this domain, cross-domain methods are absent, and `cad.command` rejects other domains.',
      '- Do not ask for tools from other domains by default. Only if the exposed list is genuinely insufficient and you explicitly need the full cross-domain catalog, call `cad.listTools({ all: true })` from a script; `cad.listTools()` returns just the current domain\'s exposed list.',
      '- Prefer one coherent script over many tiny calls; `await` each `cad.*` call, catch only expected failures, and return concise structured summaries (plus `console.log` lines when useful).',
      '- Use `sql_query` for SQL reads/writes; bind values with `params`/`namedParams`; discover schema through `sql_tables`/`sql_columns`. Scene inspection can use `cad.inspectScene` or `cad.outliner`/`cad.layers` inside scripts.',
      '- After geometry or camera changes, call `capture_view` and inspect the screenshot before claiming success.',
      '- Inspect tool results and host refusals; never claim an operation succeeded when a tool or script returned an error.',
      '- Undo or erase trial geometry instead of leaving duplicates; keep final answers concise and in the user\'s language, stating assumptions honestly.',
    );
    return lines.join('\n');
  };

  const dispatch = async (
    name: string,
    args: Readonly<Record<string, unknown>>,
    context: AgentToolContext,
  ): Promise<AgentToolResult> => {
    const tool = tools.find(entry => entry.name === name);
    if (tool === undefined) {
      throw new Error(`agent.unknown_tool: ${name} is not an active tool`);
    }
    return tool.handler({ ...args }, context);
  };

  return {
    domain,
    state,
    buildSystemPrompt,
    activeTools,
    dispatch,
  };
}

/** Script method names exposed for one domain (re-exported for contracts). */
export function agentScriptMethodsFor(domain: AgentDomainDefinition | null): readonly string[] {
  return domain === null ? [] : agentScriptMethodNames(domain);
}
