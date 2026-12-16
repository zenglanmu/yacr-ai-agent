// `run_js_script`: execute model-written JavaScript in a bounded Worker with the
// domain's `cad` API; all non-camera/non-SQL CAD operations go through scripts.

import { argsObject, objectSchema, pretty, requireString, stringSchema } from './domains/schema.ts';
import { createAgentScriptApi } from './script-api.ts';
import { runAgentScript } from './script-runner.ts';
import { CAD2D_DOMAIN } from './domains/cad2d.ts';
import { CONCEPT_DOMAIN } from './domains/concept.ts';
import type {
  AgentDomainDefinition,
  AgentHostCapabilities,
  AgentToolSpec,
} from './types.ts';

const MAX_SCRIPT_CHARS = 64 * 1024;
const MAX_RESULT_CHARS = 32_000;

function stringifyResult(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? 'null' : text;
  } catch {
    return JSON.stringify(String(value));
  }
}

export function createRunScriptTool(
  domain: AgentDomainDefinition | null,
  capabilities: AgentHostCapabilities,
): AgentToolSpec {
  return {
    name: 'run_js_script',
    description:
      'Write and run JavaScript against the `cad` script API for the active application domain '
      + (domain === null ? '(call select_domain first). ' : `(${domain.id}). `)
      + 'The code body runs inside an async function with `cad` (awaitable CAD operations) '
      + 'and `console` (log/info/warn/error are captured); use `return` to return a '
      + 'JSON-serializable summary. All drawing, editing, layers, and concept operations are '
      + 'called as `await cad.<method>({...})`; the available methods and argument shapes are '
      + 'listed in the system prompt. Runs in a worker with a 60 s timeout and is aborted by '
      + 'the conversation stop button; synchronous infinite loops are terminated.',
    parameters: objectSchema({
      code: stringSchema(
        'JavaScript statements forming the async function body; call the `cad` API and `return` a result.',
        { minLength: 1, maxLength: MAX_SCRIPT_CHARS },
      ),
    }, ['code']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const code = requireString(args, 'code');
      if (code.length > MAX_SCRIPT_CHARS) {
        throw new Error(`agent.invalid_args: code exceeds ${MAX_SCRIPT_CHARS} characters`);
      }
      const activeDomain = context.domain;
      if (activeDomain === null) {
        throw new Error('agent.domain_required: call select_domain to choose an application domain before running CAD scripts');
      }
      const activeDefinition = activeDomain === 'cad2d' ? CAD2D_DOMAIN : CONCEPT_DOMAIN;
      const api = createAgentScriptApi(context, activeDefinition, capabilities);
      const outcome = await runAgentScript({
        code,
        api,
        signal: context.signal,
      });
      const resultText = stringifyResult(outcome.result);
      if (resultText.length > MAX_RESULT_CHARS) {
        return {
          text: pretty({
            ok: true,
            truncated: true,
            resultPreview: resultText.slice(0, MAX_RESULT_CHARS),
            console: outcome.console,
            durationMs: outcome.durationMs,
          }),
        };
      }
      return {
        text: pretty({
          ok: true,
          result: outcome.result ?? null,
          console: outcome.console,
          durationMs: outcome.durationMs,
        }),
      };
    },
  };
}
