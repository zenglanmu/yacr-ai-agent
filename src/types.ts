// Shared types for the AI agent sidebar.
//
// The agent itself is a React-DOM feature, but everything that decides what the
// model may do lives in plain data: a domain definition names its tool packs and
// skills, and the registry assembles the active pi-ai tool list from those packs
// on every model request. Nothing in this file imports React or pi-ai.


/** The host transport handed to the plugin (routed invoke). */
export type AgentInvoke = <T = unknown>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>;

/** Translator slice the host passes to the plugin UI. */
export type Translate = (
  key: string,
  params?: Readonly<Record<string, string | number>>,
) => string;

/** Application domains the agent supports in this first cut. */
export type AgentDomainId = 'cad2d' | 'concept';

/** The model providers this build can drive through pi-ai today. */
export type AgentApi = 'openai-completions';

/** One configurable provider/model route. Nothing here has a compiled-in default. */
export interface AgentModelSettings {
  readonly providerId: string;
  readonly displayName: string;
  readonly api: AgentApi;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly input: readonly ('text' | 'image')[];
  readonly headers?: Readonly<Record<string, string>>;
}

/** One model entry inside a configured provider. */
export interface AgentProviderModel {
  readonly id: string;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly input: readonly ('text' | 'image')[];
}

/** One configured provider with its endpoint and model list. */
export interface AgentProviderSettings {
  readonly providerId: string;
  readonly displayName: string;
  readonly api: AgentApi;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly models: readonly AgentProviderModel[];
}

/** One transcript row shown in chat and persisted in plugin config. */
export interface AgentToolCallItem {
  readonly id: string;
  readonly name: string;
  readonly args: unknown;
  readonly status: 'running' | 'ok' | 'error';
  readonly text: string | null;
  readonly images: readonly AgentImage[];
}

/** One chat transcript row. */
export interface AgentChatItem {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly thinking: string;
  readonly images: readonly AgentImage[];
  readonly toolCalls: readonly AgentToolCallItem[];
  readonly error: string | null;
}

/** One persisted chat session. `contextMessages` is pi-ai's JSON message list. */
export interface AgentStoredSession {
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly domain: AgentDomainId | null;
  readonly items: readonly AgentChatItem[];
  readonly contextMessages: readonly unknown[];
}

/** The complete plugin config file (v2): providers, active model and chat history. */
export interface AgentPluginConfig {
  readonly version: number;
  readonly providers: readonly AgentProviderSettings[];
  readonly activeProviderId: string | null;
  readonly activeModelId: string | null;
  readonly sessions: readonly AgentStoredSession[];
  readonly activeSessionId: string | null;
}

/** A JSON Schema object accepted by pi-ai's tool declaration. */
export type JsonSchema = Readonly<Record<string, unknown>>;

/** One image block returned by a tool (raw base64, no data URL prefix). */
export interface AgentImage {
  readonly data: string;
  readonly mimeType: string;
}


/** Scalar in a `yacr-sql/1` result row. */
export type AgentSqlScalar = string | number | boolean | null;

/** Bound values for `?` or `:name` SQL placeholders. */
export type AgentSqlParameters =
  | readonly AgentSqlScalar[]
  | Readonly<Record<string, AgentSqlScalar>>;

/** One SQL statement result (the frozen host wire shape). */
export interface AgentSqlStatementResult {
  readonly sql: string;
  readonly status: 'read' | 'staged' | 'committed' | 'rolled_back' | 'begun';
  readonly columns: readonly string[];
  readonly rows: readonly (readonly AgentSqlScalar[])[];
  readonly rowCount: number;
  readonly rowsAffected: number;
  readonly affectedIds: readonly number[];
  readonly revision: number | null;
  readonly message: string;
}

/** Answer of one SQL script call. */
export interface AgentSqlResponse {
  readonly results: readonly AgentSqlStatementResult[];
}

/** Host-owned SQL runner shared with the SQL console's submit/poll lane. */
export type AgentSqlRunner = (
  sql: string,
  params?: AgentSqlParameters,
) => Promise<AgentSqlResponse>;

/** What a tool handler returns to the model and the chat projection. */
export interface AgentToolResult {
  readonly text: string;
  readonly images?: readonly AgentImage[];
  /** Optional machine-readable summary kept in the UI tool card. */
  readonly details?: Readonly<Record<string, unknown>>;
}

/** The progressive-disclosure state of one domain conversation. */
export interface AgentToolState {
  /** Loaded tool packs; `core` is always present. */
  readonly loadedPacks: Set<string>;
  /** Skill names the model has read through `load_skill`. */
  readonly loadedSkills: Set<string>;
}

/** Runtime services a tool handler may use. */
export interface AgentToolContext {
  readonly domain: AgentDomainId | null;
  readonly invoke: AgentInvoke;
  readonly sql?: AgentSqlRunner;
  readonly state: AgentToolState;
  readonly signal?: AbortSignal;
  /** Injectable delay for contract tests (no sleeps in production tests). */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Injectable monotonic clock for contract tests. */
  readonly now?: () => number;
}

/** One executable tool. */
export interface AgentToolSpec {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
  /** Host commands this tool needs; filtered out when the host lacks them. */
  readonly requiresCommands?: readonly string[];
  readonly handler: (
    args: Record<string, unknown>,
    context: AgentToolContext,
  ) => Promise<AgentToolResult>;
}

/** A named group of tools revealed together. */
export interface AgentToolPack {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  /** Extra guidance appended to the system prompt once the pack is loaded. */
  readonly instructions?: string;
  readonly tools: readonly AgentToolSpec[];
  /** Large progress-style packs can be hidden until a host capability exists. */
  readonly requiresCommands?: readonly string[];
}

/** One playbook disclosed through `load_skill`. */
export interface AgentSkill {
  /** Stable kebab-case name used by the `load_skill` tool. */
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  /** Optional command vocabulary this skill relies on. */
  readonly requiresCommands?: readonly string[];
}

/** One application-domain profile exposed to the agent. */
export interface AgentDomainDefinition {
  readonly id: AgentDomainId;
  /** Model-facing/domain title (English, stable). */
  readonly title: string;
  /** i18n key of the reader-facing domain name. */
  readonly labelKey: string;
  /** Domain contract: how its interfaces are called and what they guarantee. */
  readonly instructions: string;
  readonly packs: readonly AgentToolPack[];
  readonly skills: readonly AgentSkill[];
}

/** Host vocabulary contributed by the runtime, used to auto-assemble packs. */
export interface AgentHostCapabilities {
  /** The host's `cad_commands` answer, or `null` when unavailable. */
  readonly commands: readonly string[] | null;
  /** The host's `cad_api_status` supported operations, or `null`. */
  readonly apiOperations: readonly string[] | null;
  /** Alias → canonical command targets from `cad_command_aliases`, when available. */
  readonly aliases?: ReadonlyMap<string, string>;
}
