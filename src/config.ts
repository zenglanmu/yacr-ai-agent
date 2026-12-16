// Model settings and plugin config file shape, validation and serialization.
//
// There is deliberately no compiled-in provider, base URL, model id or API key.
// The config file (`<config-dir>/plugins/ai-agent/config.json`) holds multiple
// providers, the active provider/model route and persisted chat sessions, and is
// read/written by the host's `cad_plugin_config_*` commands. The API key never
// reaches a log or a UI label; it is a password input.

import type {
  AgentApi,
  AgentChatItem,
  AgentImage,
  AgentModelSettings,
  AgentPluginConfig,
  AgentProviderModel,
  AgentProviderSettings,
  AgentStoredSession,
  AgentToolCallItem,
} from './types.ts';

/** Version of the plugin's config file. */
export const AGENT_PLUGIN_CONFIG_VERSION = 2;

/** Legacy single-route config version, still migrated on read. */
export const AGENT_PLUGIN_CONFIG_LEGACY_VERSION = 1;

/** The only wire protocol this build drives through pi-ai. */
export const SUPPORTED_AGENT_API: AgentApi = 'openai-completions';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function modalities(value: unknown): readonly ('text' | 'image')[] {
  if (!Array.isArray(value)) return ['text'];
  const list: ('text' | 'image')[] = ['text'];
  if (value.includes('image')) list.push('image');
  return list;
}

function headersFrom(value: unknown): Readonly<Record<string, string>> | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '',
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function pushUnique<T>(list: T[], value: T): void {
  if (!list.includes(value)) list.push(value);
}

/** Whether `value` is an absolute http(s) URL. */
export function isHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.trim() === '') return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Normalize an OpenAI-compatible base URL.
 *
 * pi-ai's OpenAI completions client appends `/chat/completions` to `baseUrl`,
 * so an endpoint must include its version prefix. Users may paste a host URL
 * (`https://example.test`), a trailing slash, a full chat-completions URL, or a
 * URL already ending in a version segment (`/v1`, `/v2`, ...). We trim trailing
 * slashes, drop `/chat/completions`, and append `/v1` only when no version
 * segment is present. Invalid or non-http(s) values return null.
 */
export function normalizeAgentBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let text = value.trim();
  if (text === '') return null;
  if (!isHttpUrl(text)) return null;
  text = text.replace(/\/+$/, '');
  text = text.replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!/\/v\d+[a-z0-9.-]*$/i.test(url.pathname)) {
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/v1`;
  }
  return url.toString().replace(/\/+$/, '');
}

/** Read a non-negative numeric field from a form string. */
export function parsePositiveIntegerText(value: unknown): number | null {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/** Validation codes; the UI maps them to catalog sentences. */
export type AgentSettingsError =
  | 'agent.settings.error.provider'
  | 'agent.settings.error.provider_duplicate'
  | 'agent.settings.error.base_url'
  | 'agent.settings.error.model'
  | 'agent.settings.error.models'
  | 'agent.settings.error.api'
  | 'agent.settings.error.context'
  | 'agent.settings.error.max_tokens';

export interface AgentSettingsValidation {
  readonly ok: boolean;
  readonly errors: readonly AgentSettingsError[];
  readonly settings: AgentModelSettings | null;
}

/** Normalize and validate one flat provider/model route (also used by v1 migration). */
export function validateAgentSettings(value: unknown): AgentSettingsValidation {
  const errors: AgentSettingsError[] = [];
  const record = isRecord(value) ? value : {};
  const providerId = nonEmptyString(record['providerId']);
  if (providerId === null) pushUnique(errors, 'agent.settings.error.provider');
  const rawBaseUrl = nonEmptyString(record['baseUrl']);
  const baseUrl = rawBaseUrl === null ? null : normalizeAgentBaseUrl(rawBaseUrl);
  if (baseUrl === null) pushUnique(errors, 'agent.settings.error.base_url');
  const model = nonEmptyString(record['model']);
  if (model === null) pushUnique(errors, 'agent.settings.error.model');
  const api = nonEmptyString(record['api']) ?? SUPPORTED_AGENT_API;
  if (api !== SUPPORTED_AGENT_API) pushUnique(errors, 'agent.settings.error.api');
  const contextWindow = positiveInteger(record['contextWindow'], 0);
  if (contextWindow <= 0) pushUnique(errors, 'agent.settings.error.context');
  const maxTokens = positiveInteger(record['maxTokens'], 0);
  if (maxTokens <= 0) pushUnique(errors, 'agent.settings.error.max_tokens');
  if (errors.length > 0 || providerId === null || baseUrl === null || model === null) {
    return { ok: false, errors, settings: null };
  }
  const headers = headersFrom(record['headers']);
  return {
    ok: true,
    errors: [],
    settings: {
      providerId,
      displayName: nonEmptyString(record['displayName']) ?? providerId,
      api: SUPPORTED_AGENT_API,
      baseUrl,
      model,
      apiKey: typeof record['apiKey'] === 'string' ? record['apiKey'] : '',
      contextWindow,
      maxTokens,
      input: modalities(record['input']),
      ...(headers ? { headers } : {}),
    },
  };
}

export interface AgentProviderValidation {
  readonly ok: boolean;
  readonly errors: readonly AgentSettingsError[];
  readonly provider: AgentProviderSettings | null;
}

/** Normalize and validate one configured provider with its model list. */
export function validateAgentProvider(value: unknown): AgentProviderValidation {
  const errors: AgentSettingsError[] = [];
  const record = isRecord(value) ? value : {};
  const providerId = nonEmptyString(record['providerId']);
  if (providerId === null) pushUnique(errors, 'agent.settings.error.provider');
  const rawBaseUrl = nonEmptyString(record['baseUrl']);
  const baseUrl = rawBaseUrl === null ? null : normalizeAgentBaseUrl(rawBaseUrl);
  if (baseUrl === null) pushUnique(errors, 'agent.settings.error.base_url');
  const api = nonEmptyString(record['api']) ?? SUPPORTED_AGENT_API;
  if (api !== SUPPORTED_AGENT_API) pushUnique(errors, 'agent.settings.error.api');
  const rawModels = Array.isArray(record['models']) ? record['models'] : [];
  if (rawModels.length === 0) pushUnique(errors, 'agent.settings.error.models');
  const models: AgentProviderModel[] = [];
  const seen = new Set<string>();
  for (const entry of rawModels) {
    const raw = isRecord(entry) ? entry : {};
    let valid = true;
    const id = nonEmptyString(raw['id'] ?? raw['model']);
    if (id === null || seen.has(id)) {
      pushUnique(errors, 'agent.settings.error.model');
      valid = false;
    }
    const contextWindow = positiveInteger(raw['contextWindow'], 0);
    if (contextWindow <= 0) {
      pushUnique(errors, 'agent.settings.error.context');
      valid = false;
    }
    const maxTokens = positiveInteger(raw['maxTokens'], 0);
    if (maxTokens <= 0) {
      pushUnique(errors, 'agent.settings.error.max_tokens');
      valid = false;
    }
    if (!valid || id === null) continue;
    seen.add(id);
    models.push({ id, contextWindow, maxTokens, input: modalities(raw['input']) });
  }
  if (errors.length > 0 || providerId === null || baseUrl === null) {
    return { ok: false, errors, provider: null };
  }
  const headers = headersFrom(record['headers']);
  return {
    ok: true,
    errors: [],
    provider: {
      providerId,
      displayName: nonEmptyString(record['displayName']) ?? providerId,
      api: SUPPORTED_AGENT_API,
      baseUrl,
      apiKey: typeof record['apiKey'] === 'string' ? record['apiKey'] : '',
      ...(headers ? { headers } : {}),
      models,
    },
  };
}

/** An empty v2 plugin config (no providers, no sessions). */
export function emptyAgentPluginConfig(): AgentPluginConfig {
  return {
    version: AGENT_PLUGIN_CONFIG_VERSION,
    providers: [],
    activeProviderId: null,
    activeModelId: null,
    sessions: [],
    activeSessionId: null,
  };
}

/** Serialize the complete plugin config file (providers, active route and history). */
export function serializeAgentPluginConfig(config: AgentPluginConfig): string {
  return JSON.stringify({
    version: AGENT_PLUGIN_CONFIG_VERSION,
    providers: config.providers,
    activeProviderId: config.activeProviderId,
    activeModelId: config.activeModelId,
    sessions: config.sessions,
    activeSessionId: config.activeSessionId,
  }, null, 2);
}

function parseImage(value: unknown): AgentImage | null {
  if (!isRecord(value)) return null;
  if (typeof value['data'] !== 'string' || typeof value['mimeType'] !== 'string') return null;
  return { data: value['data'], mimeType: value['mimeType'] };
}

function parseToolCall(value: unknown): AgentToolCallItem | null {
  if (!isRecord(value)) return null;
  const id = nonEmptyString(value['id']);
  const name = typeof value['name'] === 'string' ? value['name'] : null;
  const status = value['status'];
  if (id === null || name === null) return null;
  if (status !== 'running' && status !== 'ok' && status !== 'error') return null;
  const images = Array.isArray(value['images'])
    ? value['images'].map(parseImage).filter((image): image is AgentImage => image !== null)
    : [];
  return {
    id,
    name,
    args: value['args'],
    status: status === 'running' ? 'error' : status,
    text: typeof value['text'] === 'string' ? value['text'] : null,
    images,
  };
}

function parseChatItem(value: unknown): AgentChatItem | null {
  if (!isRecord(value)) return null;
  const id = nonEmptyString(value['id']);
  const role = value['role'];
  if (id === null || (role !== 'user' && role !== 'assistant')) return null;
  const images = Array.isArray(value['images'])
    ? value['images'].map(parseImage).filter((image): image is AgentImage => image !== null)
    : [];
  const toolCalls = Array.isArray(value['toolCalls'])
    ? value['toolCalls'].map(parseToolCall).filter((call): call is AgentToolCallItem => call !== null)
    : [];
  return {
    id,
    role,
    text: typeof value['text'] === 'string' ? value['text'] : '',
    thinking: typeof value['thinking'] === 'string' ? value['thinking'] : '',
    images,
    toolCalls,
    error: typeof value['error'] === 'string' ? value['error'] : null,
  };
}

function parseStoredSession(value: unknown): AgentStoredSession | null {
  if (!isRecord(value)) return null;
  const id = nonEmptyString(value['id']);
  if (id === null) return null;
  const domain = value['domain'];
  const parsedDomain = domain === 'cad2d' || domain === 'concept' ? domain : null;
  const items = Array.isArray(value['items'])
    ? value['items'].map(parseChatItem).filter((item): item is AgentChatItem => item !== null)
    : [];
  const contextMessages = Array.isArray(value['contextMessages']) ? value['contextMessages'] : [];
  const createdAt = typeof value['createdAt'] === 'number' && Number.isFinite(value['createdAt'])
    ? value['createdAt'] : Date.now();
  const updatedAt = typeof value['updatedAt'] === 'number' && Number.isFinite(value['updatedAt'])
    ? value['updatedAt'] : createdAt;
  return {
    id,
    title: typeof value['title'] === 'string' ? value['title'] : '',
    createdAt,
    updatedAt,
    domain: parsedDomain,
    items,
    contextMessages,
  };
}

function parseProviders(value: unknown): readonly AgentProviderSettings[] | null {
  if (!Array.isArray(value)) return null;
  const providers: AgentProviderSettings[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const checked = validateAgentProvider(entry);
    if (!checked.ok || checked.provider === null) return null;
    if (seen.has(checked.provider.providerId)) return null;
    seen.add(checked.provider.providerId);
    providers.push(checked.provider);
  }
  return providers;
}

/**
 * Parse the plugin config file. Absent, malformed or wrong-version content is
 * `null` (the settings form asks for explicit entry), never a guessed route.
 * Legacy version 1 single-route configs are migrated in memory.
 */
export function parseAgentPluginConfig(content: string | null): AgentPluginConfig | null {
  if (content === null || content.trim() === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed['version'] === AGENT_PLUGIN_CONFIG_LEGACY_VERSION) {
    const checked = validateAgentSettings(parsed['model']);
    if (!checked.ok || checked.settings === null) return null;
    const settings = checked.settings;
    const provider: AgentProviderSettings = {
      providerId: settings.providerId,
      displayName: settings.displayName,
      api: settings.api,
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      ...(settings.headers ? { headers: settings.headers } : {}),
      models: [{
        id: settings.model,
        contextWindow: settings.contextWindow,
        maxTokens: settings.maxTokens,
        input: settings.input,
      }],
    };
    return {
      ...emptyAgentPluginConfig(),
      providers: [provider],
      activeProviderId: settings.providerId,
      activeModelId: settings.model,
    };
  }
  if (parsed['version'] !== AGENT_PLUGIN_CONFIG_VERSION) return null;
  const providers = parseProviders(parsed['providers']);
  if (providers === null) return null;
  const sessions = Array.isArray(parsed['sessions'])
    ? parsed['sessions'].map(parseStoredSession).filter((session): session is AgentStoredSession => session !== null)
    : [];
  const activeProviderId = typeof parsed['activeProviderId'] === 'string' ? parsed['activeProviderId'] : null;
  const activeModelId = typeof parsed['activeModelId'] === 'string' ? parsed['activeModelId'] : null;
  const activeSessionId = typeof parsed['activeSessionId'] === 'string' ? parsed['activeSessionId'] : null;
  return {
    version: AGENT_PLUGIN_CONFIG_VERSION,
    providers,
    activeProviderId,
    activeModelId,
    sessions,
    activeSessionId: sessions.some(session => session.id === activeSessionId) ? activeSessionId : null,
  };
}

/** Resolve the active route, falling back to the first configured model. */
export function resolveActiveAgentSettings(config: AgentPluginConfig | null): AgentModelSettings | null {
  if (config === null || config.providers.length === 0) return null;
  const provider = config.providers.find(entry => entry.providerId === config.activeProviderId)
    ?? config.providers[0];
  if (provider === undefined || provider.models.length === 0) return null;
  const model = provider.models.find(entry => entry.id === config.activeModelId)
    ?? provider.models[0];
  if (model === undefined) return null;
  return {
    providerId: provider.providerId,
    displayName: provider.displayName,
    api: provider.api,
    baseUrl: provider.baseUrl,
    model: model.id,
    apiKey: provider.apiKey,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    input: model.input,
    ...(provider.headers ? { headers: provider.headers } : {}),
  };
}

/** Set the active provider/model route if both exist in the config. */
export function setActiveAgentModel(
  config: AgentPluginConfig,
  providerId: string,
  modelId: string,
): AgentPluginConfig {
  const provider = config.providers.find(entry => entry.providerId === providerId);
  if (provider === undefined || !provider.models.some(model => model.id === modelId)) return config;
  return { ...config, activeProviderId: providerId, activeModelId: modelId };
}

/** Insert or replace one persisted session and make it the active session. */
export function upsertAgentSession(
  config: AgentPluginConfig,
  record: AgentStoredSession,
): AgentPluginConfig {
  if (record.items.length === 0) {
    const sessions = config.sessions.filter(session => session.id !== record.id);
    return {
      ...config,
      sessions,
      activeSessionId: config.activeSessionId === record.id ? null : config.activeSessionId,
    };
  }
  const index = config.sessions.findIndex(session => session.id === record.id);
  const sessions = index < 0
    ? [...config.sessions, record]
    : config.sessions.map((session, current) => current === index ? record : session);
  return { ...config, sessions, activeSessionId: record.id };
}

/** Remove one persisted session. */
export function removeAgentSession(config: AgentPluginConfig, sessionId: string): AgentPluginConfig {
  return {
    ...config,
    sessions: config.sessions.filter(session => session.id !== sessionId),
    activeSessionId: config.activeSessionId === sessionId ? null : config.activeSessionId,
  };
}
