// One AI conversation (chat session).
//
// The session owns the pi-ai context, the domain choice made in conversation,
// its abort controller, and a small immutable UI snapshot for React
// (`useSyncExternalStore`). React never touches pi-ai directly. Sessions can be
// restored from the plugin config file, persisted through `onPersist`, edited
// (truncate from a user message and resend) and switched between domains by the
// model through the `select_domain` tool.

import type { Context, Message, Tool } from '@earendil-works/pi-ai';
import type {
  AgentChatItem,
  AgentDomainId,
  AgentImage,
  AgentInvoke,
  AgentModelSettings,
  AgentSqlRunner,
  AgentStoredSession,
  AgentToolCallItem,
  AgentToolContext,
} from './types.ts';
import { isAgentDomain } from './registry.ts';
import { createAgentRegistry } from './registry.ts';
import type { AgentRegistry } from './registry.ts';
import { runPiAgentTurn, imageBlock } from './pi-client.ts';
import type { PiAgentEvent } from './pi-client.ts';

export type { AgentChatItem, AgentToolCallItem } from './types.ts';
export type UiChatItem = AgentChatItem;
export type UiToolCall = AgentToolCallItem;

/** Immutable snapshot read by React. */
export interface AgentConversationSnapshot {
  readonly sessionId: string;
  readonly title: string;
  readonly domain: AgentDomainId | null;
  readonly items: readonly AgentChatItem[];
  readonly running: boolean;
  readonly loadedPacks: readonly string[];
  readonly loadedSkills: readonly string[];
  readonly modelLabel: string | null;
  readonly updatedAt: number;
}

/** Host capability discovery used to assemble the registry. */
export interface AgentHostCapabilitiesInput {
  readonly commands: readonly string[] | null;
  readonly apiOperations: readonly string[] | null;
  readonly aliases?: ReadonlyMap<string, string>;
}

async function readStringArray(invoke: AgentInvoke, command: string): Promise<readonly string[] | null> {
  try {
    const raw = await invoke<unknown>(command);
    if (!Array.isArray(raw)) return null;
    return raw.filter((item): item is string => typeof item === 'string');
  } catch {
    return null;
  }
}

async function readCommandAliases(invoke: AgentInvoke): Promise<ReadonlyMap<string, string>> {
  try {
    const raw = await invoke<unknown>('cad_command_aliases');
    if (!Array.isArray(raw)) return new Map();
    const aliases = new Map<string, string>();
    for (const item of raw) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry['alias'] !== 'string' || typeof entry['command'] !== 'string') continue;
      const alias = entry['alias'].trim().toUpperCase();
      const command = entry['command'].trim().toUpperCase();
      if (alias !== '' && command !== '' && !aliases.has(alias)) aliases.set(alias, command);
    }
    return aliases;
  } catch {
    return new Map();
  }
}

async function readApiOperations(invoke: AgentInvoke): Promise<readonly string[] | null> {
  try {
    const raw = await invoke<Record<string, unknown>>('cad_api_status');
    if (!raw || !Array.isArray(raw['operations'])) return null;
    const names: string[] = [];
    for (const item of raw['operations'] as unknown[]) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      if (entry['status'] === 'supported'
        && typeof entry['namespace'] === 'string' && typeof entry['operation'] === 'string') {
        names.push(`${entry['namespace']}.${entry['operation']}`);
      }
    }
    return names;
  } catch {
    return null;
  }
}

/** Read the host's command/API capabilities once for registry assembly. */
export async function discoverAgentCapabilities(invoke: AgentInvoke): Promise<AgentHostCapabilitiesInput> {
  const [commands, apiOperations, aliases] = await Promise.all([
    readStringArray(invoke, 'cad_commands'),
    readApiOperations(invoke),
    readCommandAliases(invoke),
  ]);
  return { commands, apiOperations, aliases };
}

function modelLabel(settings: AgentModelSettings | null): string | null {
  return settings === null ? null : `${settings.providerId}/${settings.model}`;
}

function titleFromText(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean === '') return '';
  return clean.length > 56 ? `${clean.slice(0, 55)}…` : clean;
}

/** Maximum model steps for one user turn (high enough for complex multi-script builds). */
export const AGENT_MAX_STEPS = 128;

/** One conversation/session. */
export interface AgentConversation {
  readonly id: string;
  readonly registry: AgentRegistry;
  readonly state: {
    readonly sessionId: string;
    readonly title: string;
    readonly domain: AgentDomainId | null;
    readonly items: readonly AgentChatItem[];
    readonly running: boolean;
    readonly loadedPacks: readonly string[];
    readonly loadedSkills: readonly string[];
    readonly modelLabel: string | null;
    readonly updatedAt: number;
  };
  subscribe(listener: () => void): () => void;
  getSnapshot(): AgentConversationSnapshot;
  configure(settings: AgentModelSettings | null): void;
  setDomain(domain: AgentDomainId): void;
  send(text: string, images?: readonly AgentImage[]): Promise<void>;
  editAndResend(itemId: string, text: string, images?: readonly AgentImage[]): Promise<void>;
  exportSession(): AgentStoredSession;
  stop(): void;
  reset(): void;
}

let itemCounter = 0;
function nextId(prefix: string): string {
  itemCounter += 1;
  return `${prefix}-${itemCounter}`;
}

function freezeItems(items: readonly AgentChatItem[]): readonly AgentChatItem[] {
  return Object.freeze(items.map(item => Object.freeze({
    ...item,
    images: Object.freeze([...item.images]),
    toolCalls: Object.freeze(item.toolCalls.map(call => Object.freeze({
      ...call,
      images: Object.freeze([...call.images]),
    }))),
  })));
}

function replaceItem(
  items: readonly AgentChatItem[],
  index: number,
  update: (item: AgentChatItem) => AgentChatItem,
): readonly AgentChatItem[] {
  if (index < 0 || index >= items.length) return items;
  const next = [...items];
  next[index] = update(items[index]);
  return next;
}

/** Create one conversation for a stored session or a fresh chat. */
export function createAgentConversation(options: {
  readonly id?: string;
  readonly initial?: AgentStoredSession | null;
  readonly invoke: AgentInvoke;
  readonly capabilities?: AgentHostCapabilitiesInput;
  readonly settings?: AgentModelSettings | null;
  readonly sql?: AgentSqlRunner;
  readonly onPersist?: (record: AgentStoredSession) => void;
  readonly now?: () => number;
  /** Test seam: replace the pi-ai turn generator with a deterministic stream. */
  readonly turnRunner?: typeof runPiAgentTurn;
}): AgentConversation {
  const { invoke, sql } = options;
  const capabilities = options.capabilities ?? { commands: null, apiOperations: null };
  const now = options.now ?? (() => Date.now());
  const initial = options.initial ?? null;
  const sessionId = options.id ?? initial?.id ?? `session-${now().toString(36)}-${nextId('s')}`;
  let settings: AgentModelSettings | null = options.settings ?? null;
  let title = initial?.title ?? '';
  const createdAt = initial?.createdAt ?? now();
  let updatedAt = initial?.updatedAt ?? createdAt;
  let domain: AgentDomainId | null = initial !== null && isAgentDomain(initial.domain)
    ? initial.domain : null;
  let items: readonly AgentChatItem[] = initial === null ? Object.freeze([]) : freezeItems(initial.items);
  const context: Context = { messages: [] };
  if (initial !== null && Array.isArray(initial.contextMessages)) {
    try {
      context.messages = JSON.parse(JSON.stringify(initial.contextMessages)) as Message[];
    } catch {
      context.messages = [] as Message[];
    }
  }
  let registry: AgentRegistry | null = null;
  let running = false;
  let abortController: AbortController | null = null;
  const listeners = new Set<() => void>();
  let snapshot: AgentConversationSnapshot = buildSnapshot();

  function selectDomain(next: AgentDomainId): void {
    if (!isAgentDomain(next)) {
      throw new Error(`agent.invalid_args: unknown application domain ${String(next)}`);
    }
    if (domain === next) return;
    domain = next;
    registry = null;
    updatedAt = now();
    emit();
    persist();
  }

  function ensureRegistry(): AgentRegistry {
    if (registry === null || (registry.domain?.id ?? null) !== domain) {
      registry = createAgentRegistry(domain, capabilities, { onSelectDomain: selectDomain });
    }
    return registry;
  }

  function buildSnapshot(): AgentConversationSnapshot {
    const current = ensureRegistry();
    return Object.freeze({
      sessionId,
      title,
      domain,
      items,
      running,
      loadedPacks: Object.freeze([...current.state.loadedPacks]),
      loadedSkills: Object.freeze([...current.state.loadedSkills]),
      modelLabel: modelLabel(settings),
      updatedAt,
    });
  }

  function emit(): void {
    snapshot = buildSnapshot();
    for (const listener of [...listeners]) listener();
  }

  function exportSession(): AgentStoredSession {
    return {
      id: sessionId,
      title,
      createdAt,
      updatedAt,
      domain,
      items,
      contextMessages: [...context.messages] as unknown[],
    };
  }

  function persist(): void {
    if (options.onPersist === undefined) return;
    try {
      options.onPersist(exportSession());
    } catch {
      // The host callback reports write failures separately; persistence must
      // never break the chat stream.
    }
  }

  function pushItem(item: AgentChatItem): number {
    items = freezeItems([...items, item]);
    return items.length - 1;
  }

  function updateItem(index: number, update: (item: AgentChatItem) => AgentChatItem): void {
    items = freezeItems(replaceItem(items, index, update));
  }

  function piTools(current: AgentRegistry): Tool[] {
    return current.activeTools().map(tool => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters as Record<string, unknown>,
    }));
  }

  async function send(text: string, images: readonly AgentImage[] = []): Promise<void> {
    if (running) return;
    if (settings === null) {
      pushItem({
        id: nextId('assistant'), role: 'assistant', text: '', thinking: '',
        images: [], toolCalls: [], error: 'agent.error.no_model',
      });
      updatedAt = now();
      emit();
      persist();
      return;
    }
    const trimmed = text.trim();
    if (trimmed === '' && images.length === 0) return;
    const currentSettings = settings;
    running = true;
    abortController = new AbortController();
    const signal = abortController.signal;
    const userImages = images.map(image => ({ ...image }));
    if (title === '') title = titleFromText(trimmed);
    items = freezeItems([...items, {
      id: nextId('user'),
      role: 'user',
      text: trimmed,
      thinking: '',
      images: userImages,
      toolCalls: [],
      error: null,
    }]);
    const userContent = userImages.length === 0
      ? trimmed
      : [
        { type: 'text' as const, text: trimmed === '' ? 'Attached image(s).' : trimmed },
        ...userImages.map(imageBlock),
      ];
    context.messages.push({
      role: 'user',
      content: userContent,
      timestamp: now(),
    });
    updatedAt = now();
    persist();
    emit();

    let assistantIndex = -1;
    const ensureAssistant = (): number => {
      if (assistantIndex >= 0 && assistantIndex < items.length) return assistantIndex;
      assistantIndex = pushItem({
        id: nextId('assistant'),
        role: 'assistant',
        text: '',
        thinking: '',
        images: [],
        toolCalls: [],
        error: null,
      });
      return assistantIndex;
    };

    const toolContext: AgentToolContext = {
      get domain() { return domain; },
      invoke,
      sql,
      get state() { return ensureRegistry().state; },
      signal,
    };
    const runner = options.turnRunner ?? runPiAgentTurn;

    try {
      const events = runner({
        settings: currentSettings,
        context,
        signal,
        maxSteps: AGENT_MAX_STEPS,
        beforeStep: () => {
          const current = ensureRegistry();
          context.systemPrompt = current.buildSystemPrompt();
          context.tools = piTools(current);
        },
        executeTool: async (call, args) => {
          const current = ensureRegistry();
          return current.dispatch(call.name, args, toolContext);
        },
      });
      for await (const event of events as AsyncGenerator<PiAgentEvent>) {
        if (event.type === 'step_start') {
          assistantIndex = pushItem({
            id: nextId('assistant'),
            role: 'assistant',
            text: '',
            thinking: '',
            images: [],
            toolCalls: [],
            error: null,
          });
          updatedAt = now();
          emit();
          continue;
        }
        if (event.type === 'text_delta') {
          const index = ensureAssistant();
          updateItem(index, item => ({ ...item, text: item.text + event.delta }));
          updatedAt = now();
          emit();
          continue;
        }
        if (event.type === 'thinking_delta') {
          const index = ensureAssistant();
          updateItem(index, item => ({ ...item, thinking: item.thinking + event.delta }));
          updatedAt = now();
          emit();
          continue;
        }
        if (event.type === 'tool_start') {
          const index = ensureAssistant();
          updateItem(index, item => ({
            ...item,
            toolCalls: [...item.toolCalls, {
              id: event.call.id,
              name: event.call.name,
              args: event.args,
              status: 'running',
              text: null,
              images: [],
            }],
          }));
          updatedAt = now();
          emit();
          continue;
        }
        if (event.type === 'tool_result') {
          const index = ensureAssistant();
          updateItem(index, item => ({
            ...item,
            toolCalls: item.toolCalls.map(call => call.id === event.call.id
              ? {
                ...call,
                status: event.isError ? 'error' : 'ok',
                text: event.result.text,
                images: event.result.images ?? [],
              }
              : call),
          }));
          updatedAt = now();
          emit();
          continue;
        }
        if (event.type === 'error') {
          const index = ensureAssistant();
          updateItem(index, item => ({
            ...item,
            error: event.aborted ? 'agent.aborted' : event.message,
          }));
          updatedAt = now();
          emit();
          continue;
        }
        if (event.type === 'done') {
          updatedAt = now();
          emit();
        }
      }
    } catch (error) {
      const index = ensureAssistant();
      updateItem(index, item => ({
        ...item,
        error: error instanceof Error ? error.message : String(error),
      }));
      updatedAt = now();
      emit();
    } finally {
      running = false;
      abortController = null;
      updatedAt = now();
      persist();
      emit();
    }
  }

  async function editAndResend(
    itemId: string,
    text: string,
    images: readonly AgentImage[] = [],
  ): Promise<void> {
    if (running) return;
    const index = items.findIndex(item => item.id === itemId && item.role === 'user');
    if (index < 0) return;
    const prefix = items.slice(0, index);
    const userOrdinal = prefix.filter(item => item.role === 'user').length;
    let bestCut = 0;
    let ordinal = 0;
    for (let i = 0; i < context.messages.length; i += 1) {
      if (context.messages[i].role !== 'user') continue;
      if (ordinal === userOrdinal) {
        bestCut = i;
        break;
      }
      ordinal += 1;
    }
    items = freezeItems(prefix);
    context.messages = context.messages.slice(0, bestCut);
    if (userOrdinal === 0) {
      const nextTitle = titleFromText(text);
      if (nextTitle !== '') title = nextTitle;
    }
    updatedAt = now();
    emit();
    await send(text, images);
  }

  return {
    id: sessionId,
    get registry() {
      return ensureRegistry();
    },
    get state() {
      return snapshot;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot(): AgentConversationSnapshot {
      return snapshot;
    },
    configure(next: AgentModelSettings | null): void {
      settings = next;
      emit();
    },
    setDomain(next: AgentDomainId): void {
      selectDomain(next);
    },
    send,
    editAndResend,
    exportSession,
    stop(): void {
      abortController?.abort();
    },
    reset(): void {
      abortController?.abort();
      abortController = null;
      running = false;
      context.messages = [] as Message[];
      registry = null;
      domain = null;
      items = Object.freeze([]);
      title = '';
      updatedAt = now();
      persist();
      emit();
    },
  };
}
