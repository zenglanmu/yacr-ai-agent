// The dedicated SQL query tool: one `sql_query` tool call runs yacr-sql/1 over
// the in-memory drawing through the host's shared submit/poll SQL lane.
//
// Writes (`INSERT`/`UPDATE`/`DELETE`) stage a transaction on the host until the
// script (or a later call) runs `COMMIT`; `COMMIT` is a drawing commit/undo
// step, not a file save. Results are bounded before they reach the model.

import { argsObject, arraySchema, objectSchema, pretty, requireString, stringSchema } from './domains/schema.ts';
import type { AgentSqlParameters, AgentSqlScalar, AgentSqlStatementResult, AgentToolSpec } from './types.ts';

const MAX_SQL_ROWS = 500;
const MAX_SQL_CHARS = 64 * 1024;

const scalarSchema = {
  anyOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { type: 'null' },
  ],
};

function isScalar(value: unknown): value is AgentSqlScalar {
  return value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
}

function parseParameters(args: Record<string, unknown>): AgentSqlParameters | undefined {
  const positional = args['params'];
  const named = args['namedParams'];
  if (positional !== undefined && named !== undefined) {
    throw new Error('agent.invalid_args: pass either params or namedParams, not both');
  }
  if (positional !== undefined) {
    if (!Array.isArray(positional) || positional.some(item => !isScalar(item))) {
      throw new Error('agent.invalid_args: params must be an array of string/number/boolean/null');
    }
    return positional as AgentSqlScalar[];
  }
  if (named !== undefined) {
    if (named === null || typeof named !== 'object' || Array.isArray(named)) {
      throw new Error('agent.invalid_args: namedParams must be an object of scalars');
    }
    const record = named as Record<string, unknown>;
    for (const [key, value] of Object.entries(record)) {
      if (!isScalar(value)) {
        throw new Error(`agent.invalid_args: namedParams.${key} must be a scalar`);
      }
    }
    return record as Record<string, AgentSqlScalar>;
  }
  return undefined;
}

function compactResults(results: readonly AgentSqlStatementResult[]): {
  readonly results: readonly AgentSqlStatementResult[];
  readonly truncated: boolean;
} {
  let remaining = MAX_SQL_ROWS;
  let truncated = false;
  const compact = results.map(result => {
    if (result.rows.length <= remaining) {
      remaining -= result.rows.length;
      return result;
    }
    const rows = result.rows.slice(0, Math.max(0, remaining));
    remaining = 0;
    truncated = true;
    return { ...result, rows, rowCount: rows.length, truncatedRows: result.rowCount };
  });
  return { results: compact, truncated };
}

export function createSqlQueryTool(): AgentToolSpec {
  return {
    name: 'sql_query',
    description:
      'Execute one yacr-sql/1 SQL script over the in-memory drawing. Use SELECT / SHOW TABLES '
      + '/ DESCRIBE for the catalog (`sql_tables`, `sql_columns`) and data. INSERT/UPDATE/DELETE '
      + 'stage a transaction; run COMMIT in this or a later sql_query call to apply one drawing '
      + 'revision/undo step (COMMIT is not file SAVE); ROLLBACK discards staged changes. '
      + 'Bind values with params (for ?) or namedParams (for :name) instead of interpolation. '
      + 'Result rows are capped at 500 per call.',
    parameters: objectSchema({
      sql: stringSchema('SQL script text for yacr-sql/1.', { minLength: 1, maxLength: MAX_SQL_CHARS }),
      params: arraySchema(scalarSchema, 'Positional values for ? placeholders.'),
      namedParams: {
        type: 'object',
        description: 'Named values for :name placeholders.',
        additionalProperties: scalarSchema,
      },
    }, ['sql']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const sql = requireString(args, 'sql');
      if (sql.length > MAX_SQL_CHARS) {
        throw new Error(`agent.invalid_args: sql exceeds ${MAX_SQL_CHARS} characters`);
      }
      if (context.sql === undefined) {
        throw new Error('agent.sql_unavailable: this carrier has no SQL lane');
      }
      const params = parseParameters(args);
      const response = await context.sql(sql, params);
      const compact = compactResults(response.results);
      return {
        text: pretty({
          ok: true,
          results: compact.results,
          truncated: compact.truncated,
        }),
      };
    },
  };
}
