// Editing, selection and layer tools shared by the supported domains.
//
// All mutation tools preselect their entity ids before starting a capture tool
// (changing selection during a running non-selection tool cancels it) and wait
// for the observable status transition before returning.

import type { CadStatusSnapshot } from '../cad-driver.ts';
import type { AgentToolContext, AgentToolResult, AgentToolSpec } from '../types.ts';
import { baselineOf, driverFor } from './primitives.ts';
import {
  argsObject,
  arraySchema,
  booleanSchema,
  integerSchema,
  numberSchema,
  objectSchema,
  optionalNumber,
  point2Schema,
  pretty,
  requireIdList,
  requireNumber,
  requirePoint2,
  requireString,
  stringSchema,
  withZ,
} from './schema.ts';

function idsSchema(): ReturnType<typeof arraySchema> {
  return arraySchema(integerSchema('Entity id from cad_outliner/list_entities.', { minimum: 0 }), 'One or more top-level entity ids.', { minItems: 1 });
}

function listEntitiesTool(): AgentToolSpec {
  return {
    name: 'list_entities',
    description:
      'List model-space entities from cad_outliner with their numeric entity ids, '
      + 'kinds, labels and hidden flags. Use these ids with select_entities and the '
      + 'editing tools. Read-only.',
    parameters: objectSchema({
      limit: integerSchema('Maximum rows to return (default 200, max 1024).', { minimum: 1 }),
    }),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const limit = Math.min(1024, Math.max(1, Math.floor(optionalNumber(args, 'limit', 200))));
      const driver = driverFor(context);
      const answer = await driver.outliner();
      const rows = answer.rows.slice(0, limit).map(row => ({
        id: row.id,
        kind: row.kind,
        label: row.label,
        depth: row.depth,
        hidden: row.hidden,
        selectable: row.selectable,
        selectIds: row.selectIds,
      }));
      return {
        text: pretty({
          revision: answer.revision,
          total: answer.total,
          truncated: answer.truncated || answer.rows.length > limit,
          rows,
        }),
      };
    },
  };
}

function selectEntitiesTool(): AgentToolSpec {
  return {
    name: 'select_entities',
    description:
      'Replace the current selection with the given entity ids. Any active capture '
      + 'tool is cancelled. Use list_entities first.',
    parameters: objectSchema({ ids: idsSchema() }, ['ids']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const ids = requireIdList(args);
      const driver = driverFor(context);
      const status = await driver.selectEntities(ids);
      return { text: pretty({ ok: true, selected: status.selectionCount, ids }) };
    },
  };
}

function eraseEntitiesTool(): AgentToolSpec {
  return {
    name: 'erase_entities',
    description:
      'Select the given entity ids and erase them in one command/undo step. Returns '
      + 'the resulting entity count.',
    parameters: objectSchema({ ids: idsSchema() }, ['ids']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const ids = requireIdList(args);
      const driver = driverFor(context);
      await driver.selectEntities(ids);
      const baseline = await driver.status();
      const status = await driver.runCommand('ERASE', {
        predicate: state => state.entityCount !== null && baseline.entityCount !== null
          && state.entityCount < baseline.entityCount,
      });
      return { text: pretty({ ok: true, erased: ids, entityCount: status.entityCount }) };
    },
  };
}

async function transformResult(
  tool: string,
  ids: readonly number[],
  status: CadStatusSnapshot,
  extra: Record<string, unknown> = {},
): Promise<AgentToolResult> {
  return {
    text: pretty({
      ok: true,
      command: tool,
      ids,
      entityCount: status.entityCount,
      ...extra,
    }),
  };
}

function moveEntitiesTool(): AgentToolSpec {
  return {
    name: 'move_entities',
    description:
      'Move the selected entity ids by the vector (to - from). Selects the ids first, '
      + 'then drives the MOVE capture with exact base/destination points.',
    parameters: objectSchema({
      ids: idsSchema(),
      from: point2Schema('Base point [x, y] in current coordinates.'),
      to: point2Schema('Destination point [x, y]; the displacement is to - from.'),
    }, ['ids', 'from', 'to']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const ids = requireIdList(args);
      const from = requirePoint2(args, 'from');
      const to = requirePoint2(args, 'to');
      const driver = driverFor(context);
      await driver.selectEntities(ids);
      const started = await driver.beginTool('MOVE', 'draw.move');
      const baseline = baselineOf(started);
      await driver.capturePoint(withZ(from), 1);
      await driver.capturePoint(withZ(to), 2);
      const status = await driver.confirmTool(baseline);
      return transformResult('MOVE', ids, status, { delta: [to[0] - from[0], to[1] - from[1]] });
    },
  };
}

function copyEntitiesTool(): AgentToolSpec {
  return {
    name: 'copy_entities',
    description:
      'Copy the selected entity ids by the vector (to - from). Selects the ids first, '
      + 'then drives the COPY capture with exact base/destination points. Returns the '
      + 'new copy ids.',
    parameters: objectSchema({
      ids: idsSchema(),
      from: point2Schema('Base point [x, y].'),
      to: point2Schema('Destination point [x, y]; the displacement is to - from.'),
    }, ['ids', 'from', 'to']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const ids = requireIdList(args);
      const from = requirePoint2(args, 'from');
      const to = requirePoint2(args, 'to');
      const driver = driverFor(context);
      const before = await driver.outliner();
      await driver.selectEntities(ids);
      const started = await driver.beginTool('COPY', 'draw.copy');
      const baseline = baselineOf(started);
      await driver.capturePoint(withZ(from), 1);
      await driver.capturePoint(withZ(to), 2);
      const status = await driver.confirmTool(baseline, { requireEntityChange: true });
      const after = await driver.outliner();
      const created = await driver.newEntityIds(before, after);
      return transformResult('COPY', ids, status, {
        delta: [to[0] - from[0], to[1] - from[1]],
        createdIds: created,
      });
    },
  };
}

function rotateEntitiesTool(): AgentToolSpec {
  return {
    name: 'rotate_entities',
    description:
      'Rotate the selected entity ids about a base point by angleDegrees (counter-'
      + 'clockwise positive). Selects the ids first, then drives the ROTATE capture '
      + 'with a direction point derived from the angle.',
    parameters: objectSchema({
      ids: idsSchema(),
      base: point2Schema('Rotation base point [x, y].'),
      angleDegrees: numberSchema('Rotation angle in degrees; positive is counter-clockwise.'),
    }, ['ids', 'base', 'angleDegrees']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const ids = requireIdList(args);
      const base = requirePoint2(args, 'base');
      const angleDegrees = requireNumber(args, 'angleDegrees');
      const radians = angleDegrees * Math.PI / 180;
      const direction: readonly [number, number] = [
        base[0] + Math.cos(radians) * 10,
        base[1] + Math.sin(radians) * 10,
      ];
      const driver = driverFor(context);
      await driver.selectEntities(ids);
      const started = await driver.beginTool('ROTATE', 'draw.rotate');
      const baseline = baselineOf(started);
      await driver.capturePoint(withZ(base), 1);
      await driver.capturePoint(withZ(direction), 2);
      const status = await driver.confirmTool(baseline);
      return transformResult('ROTATE', ids, status, { base, angleDegrees });
    },
  };
}

function scaleEntitiesTool(): AgentToolSpec {
  return {
    name: 'scale_entities',
    description:
      'Scale the selected entity ids uniformly about a base point by a positive factor. '
      + 'Selects the ids first, then drives the SCALE capture with base, reference and '
      + 'target points.',
    parameters: objectSchema({
      ids: idsSchema(),
      base: point2Schema('Scale base point [x, y].'),
      factor: numberSchema('Positive uniform scale factor.', { exclusiveMinimum: 0 }),
    }, ['ids', 'base', 'factor']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const ids = requireIdList(args);
      const base = requirePoint2(args, 'base');
      const factor = requireNumber(args, 'factor', { positive: true });
      const reference: readonly [number, number] = [base[0] + 1, base[1]];
      const target: readonly [number, number] = [base[0] + factor, base[1]];
      const driver = driverFor(context);
      await driver.selectEntities(ids);
      const started = await driver.beginTool('SCALE', 'draw.scale');
      const baseline = baselineOf(started);
      await driver.capturePoint(withZ(base), 1);
      await driver.capturePoint(withZ(reference), 2);
      await driver.capturePoint(withZ(target), 3);
      const status = await driver.confirmTool(baseline);
      return transformResult('SCALE', ids, status, { base, factor });
    },
  };
}

function undoRedoTool(command: 'UNDO' | 'REDO'): AgentToolSpec {
  const name = command === 'UNDO' ? 'undo' : 'redo';
  return {
    name,
    description:
      command === 'UNDO'
        ? 'Undo the most recent document transaction (wraps the UNDO command).'
        : 'Redo the most recently undone transaction (wraps the REDO command).',
    parameters: objectSchema({}),
    handler: async (_rawArgs, context) => {
      const driver = driverFor(context);
      const status = await driver.runCommand(command);
      return { text: pretty({ ok: true, command, entityCount: status.entityCount }) };
    },
  };
}

function wakeMessage(status: CadStatusSnapshot): Record<string, unknown> {
  return { entityCount: status.entityCount };
}

export const EDIT_TOOLS: readonly AgentToolSpec[] = Object.freeze([
  listEntitiesTool(),
  selectEntitiesTool(),
  eraseEntitiesTool(),
  moveEntitiesTool(),
  copyEntitiesTool(),
  rotateEntitiesTool(),
  scaleEntitiesTool(),
  undoRedoTool('UNDO'),
  undoRedoTool('REDO'),
]);

function sleepFor(context: AgentToolContext, ms: number): Promise<void> {
  return context.sleep ? context.sleep(ms) : new Promise(resolve => { setTimeout(resolve, ms); });
}

async function waitLayer(
  context: AgentToolContext,
  predicate: (layers: readonly Record<string, unknown>[], active: string | null) => boolean,
  label: string,
): Promise<Record<string, unknown>> {
  const now = context.now ?? (() => Date.now());
  const deadline = now() + 4000;
  while (true) {
    const raw = await context.invoke<Record<string, unknown>>('cad_layers');
    const layers = Array.isArray(raw?.['layers'])
      ? (raw['layers'] as unknown[]).filter(
        (item): item is Record<string, unknown> => item !== null && typeof item === 'object' && !Array.isArray(item),
      )
      : [];
    const active = typeof raw?.['active'] === 'string' ? raw['active'] as string : null;
    if (predicate(layers, active)) return raw;
    if (now() >= deadline) throw new Error(`agent.wait_timeout: ${label}`);
    await sleepFor(context, 25);
  }
}

function layerName(args: Record<string, unknown>): string {
  const name = requireString(args, 'name').trim();
  if (name.length > 255 || /[\r\n]/.test(name)) {
    throw new Error('agent.invalid_args: layer name must be one line of at most 255 characters');
  }
  return name;
}

function listLayersTool(): AgentToolSpec {
  return {
    name: 'list_layers',
    description: 'Read the drawing layer table and the active layer through cad_layers.',
    parameters: objectSchema({}),
    handler: async (_rawArgs, context) => {
      const driver = driverFor(context);
      const raw = await driver.layers();
      return { text: pretty(raw) };
    },
  };
}

function createLayerTool(): AgentToolSpec {
  return {
    name: 'create_layer',
    description: 'Create one new layer with the given name (cad_create_layer) and wait until it appears.',
    parameters: objectSchema({
      name: stringSchema('New layer name.', { minLength: 1, maxLength: 255 }),
    }, ['name']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const name = layerName(args);
      const ack = await context.invoke<Record<string, unknown>>('cad_create_layer', { name });
      if (ack?.['accepted'] !== true) throw new Error('agent.invalid_args: cad_create_layer was not accepted');
      await waitLayer(context, layers => layers.some(layer => layer['name'] === name), `create layer ${name}`);
      return { text: pretty({ ok: true, layer: name, ...wakeMessage(await driverFor(context).status()) }) };
    },
  };
}

function setActiveLayerTool(): AgentToolSpec {
  return {
    name: 'set_active_layer',
    description: 'Make an existing layer current for newly created entities (cad_set_active_layer).',
    parameters: objectSchema({
      name: stringSchema('Existing layer name.', { minLength: 1, maxLength: 255 }),
    }, ['name']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const name = layerName(args);
      const ack = await context.invoke<Record<string, unknown>>('cad_set_active_layer', { name });
      if (ack?.['accepted'] !== true) throw new Error('agent.invalid_args: cad_set_active_layer was not accepted');
      await waitLayer(context, (_layers, active) => active === name, `active layer ${name}`);
      return { text: pretty({ ok: true, active: name }) };
    },
  };
}

function setLayerVisibleTool(): AgentToolSpec {
  return {
    name: 'set_layer_visible',
    description: 'Show or hide one layer (cad_set_layer_visible), then wait until cad_layers reports it.',
    parameters: objectSchema({
      name: stringSchema('Layer name.', { minLength: 1, maxLength: 255 }),
      visible: booleanSchema('true to show, false to hide.'),
    }, ['name', 'visible']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const name = layerName(args);
      if (typeof args['visible'] !== 'boolean') throw new Error('agent.invalid_args: visible must be boolean');
      const visible = args['visible'] as boolean;
      const ack = await context.invoke<Record<string, unknown>>('cad_set_layer_visible', { name, visible });
      if (ack?.['accepted'] !== true) throw new Error('agent.invalid_args: cad_set_layer_visible was not accepted');
      await waitLayer(
        context,
        layers => layers.some(layer => layer['name'] === name && layer['visible'] === visible),
        `layer ${name} visible=${String(visible)}`,
      );
      return { text: pretty({ ok: true, layer: name, visible }) };
    },
  };
}

export const LAYER_TOOLS: readonly AgentToolSpec[] = Object.freeze([
  listLayersTool(),
  createLayerTool(),
  setActiveLayerTool(),
  setLayerVisibleTool(),
]);
