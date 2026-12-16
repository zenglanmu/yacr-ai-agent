// The one module that imports pi-ai's runtime.
//
// `@earendil-works/pi-ai` is the agent engine: it builds the OpenAI-compatible
// request, streams assistant text/thinking/tool calls, and normalizes the
// transcript. This module wraps that surface in a small, transport-injectable
// runner so the rest of the sidebar never imports pi-ai directly.
//
// Bundle note: runtime imports come from `@earendil-works/pi-ai/models` plus the
// lazy OpenAI-completions API entry, so the built-in provider catalogs and the
// AWS/Anthropic/Google SDKs stay out of the entry chunk.

import { createModels, createProvider } from '@earendil-works/pi-ai/models';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { validateToolCall } from '@earendil-works/pi-ai/utils/validation';
import type {
  AssistantMessage,
  Context,
  Model,
  Models,
  TextContent,
  ImageContent,
  Tool,
  ToolCall,
  ToolResultMessage,
  Provider,
} from '@earendil-works/pi-ai';
import type { AgentImage, AgentModelSettings, AgentToolResult } from './types.ts';

/** The model implementation this build creates. */
export type AgentChatModel = Model<'openai-completions'>;

/** A ready pi-ai collection plus the selected model. */
export interface PiClient {
  readonly models: Models;
  readonly model: AgentChatModel;
}

/** Optional transport/test seams. */
export interface PiClientOptions {
  /** Override `globalThis.fetch` (tests, or a future native transport). */
  readonly fetch?: typeof globalThis.fetch;
  /** Prebuilt collection/model (used by offline contract tests). */
  readonly models?: Models;
  readonly model?: AgentChatModel;
}

/**
 * Build the pi-ai model from runtime settings.
 *
 * Nothing is cached at module scope: a settings edit creates a new client, so a
 * request that started under the old route cannot finish under the new one.
 */
export function createPiClient(
  settings: AgentModelSettings,
  options: PiClientOptions = {},
): PiClient {
  if (options.models && options.model) {
    return { models: options.models, model: options.model };
  }
  const model: AgentChatModel = {
    id: settings.model,
    name: settings.model,
    api: 'openai-completions',
    provider: settings.providerId,
    baseUrl: settings.baseUrl,
    reasoning: false,
    input: settings.input.includes('image') ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: settings.contextWindow,
    maxTokens: settings.maxTokens,
    ...(settings.headers ? { headers: { ...settings.headers } } : {}),
  };
  const provider: Provider = createProvider({
    id: settings.providerId,
    name: settings.displayName || settings.providerId,
    baseUrl: settings.baseUrl,
    auth: {
      apiKey: {
        name: settings.displayName || settings.providerId,
        resolve: async ({ credential }) => ({
          auth: { apiKey: credential?.key ?? settings.apiKey },
        }),
      },
    },
    models: [model],
    api: openAICompletionsApi(),
  });
  const models = createModels();
  models.setProvider(provider);
  return { models, model };
}

/** One normalized event streamed by the agent loop. */
export type PiAgentEvent =
  | { readonly type: 'step_start'; readonly step: number }
  | { readonly type: 'text_delta'; readonly step: number; readonly delta: string }
  | { readonly type: 'thinking_delta'; readonly step: number; readonly delta: string }
  | {
    readonly type: 'tool_start';
    readonly step: number;
    readonly call: ToolCall;
    readonly args: Readonly<Record<string, unknown>>;
  }
  | {
    readonly type: 'tool_result';
    readonly step: number;
    readonly call: ToolCall;
    readonly result: AgentToolResult;
    readonly isError: boolean;
  }
  | {
    readonly type: 'error';
    readonly step: number;
    readonly message: string;
    readonly aborted: boolean;
  }
  | { readonly type: 'done'; readonly steps: number; readonly message: AssistantMessage };

/** Inputs to one user-turn run (which may span multiple model steps). */
export interface PiAgentTurnOptions {
  readonly settings: AgentModelSettings;
  /** The persistent conversation context; mutated with assistant/tool messages. */
  readonly context: Context;
  /** Refresh `context.systemPrompt`/`context.tools` before each model step. */
  readonly beforeStep?: (step: number) => void;
  /** Execute one validated tool call. */
  readonly executeTool: (
    call: ToolCall,
    args: Readonly<Record<string, unknown>>,
  ) => Promise<AgentToolResult>;
  readonly signal?: AbortSignal;
  readonly maxSteps?: number;
  readonly client?: PiClient;
  readonly fetch?: typeof globalThis.fetch;
}

const MAX_STEPS_DEFAULT = 16;

function toolContent(result: AgentToolResult): (TextContent | ImageContent)[] {
  const content: (TextContent | ImageContent)[] = [{ type: 'text', text: result.text }];
  for (const image of result.images ?? []) {
    content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
  }
  return content;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Run one user turn through pi-ai until the model stops asking for tools.
 *
 * Each step:
 *   1. refresh the system prompt + active tool schemas from the registry,
 *   2. stream the model response (text/thinking deltas forwarded live),
 *   3. append the assistant message,
 *   4. validate and execute every tool call in order, appending one toolResult,
 *   5. repeat while the model stopped for `toolUse`.
 *
 * Errors are yielded as events (never thrown out of the generator) so the UI
 * always has a terminal state.
 */
export async function* runPiAgentTurn(
  options: PiAgentTurnOptions,
): AsyncGenerator<PiAgentEvent, void, void> {
  const { settings, context, beforeStep, executeTool } = options;
  const client = options.client ?? createPiClient(settings, { fetch: options.fetch });
  const maxSteps = Math.max(1, Math.floor(options.maxSteps ?? MAX_STEPS_DEFAULT));
  for (let step = 0; step < maxSteps; step += 1) {
    if (options.signal?.aborted) {
      yield { type: 'error', step, message: 'agent.aborted', aborted: true };
      return;
    }
    beforeStep?.(step);
    yield { type: 'step_start', step };
    const stream = client.models.streamSimple(client.model, context, {
      apiKey: settings.apiKey,
      signal: options.signal,
      fetch: options.fetch,
      maxTokens: settings.maxTokens,
    });
    let failed: { message: string; aborted: boolean } | null = null;
    try {
      for await (const event of stream) {
        if (event.type === 'text_delta') {
          yield { type: 'text_delta', step, delta: event.delta };
        } else if (event.type === 'thinking_delta') {
          yield { type: 'thinking_delta', step, delta: event.delta };
        } else if (event.type === 'error') {
          failed = {
            message: event.error.errorMessage ?? event.reason,
            aborted: event.reason === 'aborted',
          };
        }
      }
    } catch (error) {
      failed = { message: errorText(error), aborted: options.signal?.aborted === true };
    }
    if (failed !== null) {
      yield { type: 'error', step, message: failed.message, aborted: failed.aborted };
      return;
    }
    if (options.signal?.aborted) {
      yield { type: 'error', step, message: 'agent.aborted', aborted: true };
      return;
    }
    const assistant = await stream.result();
    if (assistant.stopReason === 'error' || assistant.stopReason === 'aborted') {
      yield {
        type: 'error',
        step,
        message: assistant.errorMessage ?? assistant.stopReason,
        aborted: assistant.stopReason === 'aborted',
      };
      return;
    }
    context.messages.push(assistant);
    const calls = assistant.content.filter(
      (block): block is ToolCall => block.type === 'toolCall',
    );
    if (calls.length === 0) {
      yield { type: 'done', steps: step + 1, message: assistant };
      return;
    }
    for (const call of calls) {
      let args: Record<string, unknown> = { ...(call.arguments as Record<string, unknown>) };
      let validationError: string | null = null;
      if (call.argumentsError) {
        validationError = `Invalid tool arguments: ${call.argumentsError}`;
      } else {
        try {
          args = validateToolCall((context.tools ?? []) as Tool[], call) as Record<string, unknown>;
        } catch (error) {
          validationError = errorText(error);
        }
      }
      yield { type: 'tool_start', step, call, args };
      if (validationError !== null) {
        const result: AgentToolResult = { text: validationError };
        const message: ToolResultMessage = {
          role: 'toolResult',
          toolCallId: call.id,
          toolName: call.name,
          content: toolContent(result),
          isError: true,
          timestamp: Date.now(),
        };
        context.messages.push(message);
        yield { type: 'tool_result', step, call, result, isError: true };
        continue;
      }
      let result: AgentToolResult;
      let isError = false;
      try {
        result = await executeTool(call, args);
      } catch (error) {
        result = { text: errorText(error) };
        isError = true;
      }
      const message: ToolResultMessage = {
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        content: toolContent(result),
        isError,
        timestamp: Date.now(),
      };
      context.messages.push(message);
      yield { type: 'tool_result', step, call, result, isError };
    }
  }
  yield {
    type: 'error',
    step: maxSteps,
    message: `agent.max_steps: stopped after ${maxSteps} model steps`,
    aborted: false,
  };
}

/** Convert an AgentImage into pi-ai's image block shape (shared with user input). */
export function imageBlock(image: AgentImage): ImageContent {
  return { type: 'image', data: image.data, mimeType: image.mimeType };
}
