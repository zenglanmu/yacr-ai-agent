// Concept-modeling tools: massing from closed profiles, extrusion, booleans,
// pyramid primitives, paint, MAKE2D and named scenes.
//
// These operations are built from the existing host surfaces only:
//   * closed profiles via the RECTANG/CIRCLE capture tools;
//   * extrusion via the zero-point EXTRUDE tool + extrudeDistance + CONFIRM;
//   * booleans via the selection-based UNION/SUBTRACT/INTERSECT commands;
//   * PYRAMID via its typed command-line form;
//   * presentation via PAINT/MATERIALS, MAKE2D and SCENE commands.

import type { OutlinerSnapshot } from '../cad-driver.ts';
import type { AgentToolContext, AgentToolResult, AgentToolSpec } from '../types.ts';
import { baselineOf, createdResult, driverFor, failSeqOf } from './primitives.ts';
import {
  argsObject,
  arraySchema,
  booleanSchema,
  integerSchema,
  numberSchema,
  objectSchema,
  optionalBoolean,
  optionalNumber,
  optionalString,
  point2Schema,
  pretty,
  requireIdList,
  requireNumber,
  requirePoint2,
  requireString,
  stringSchema,
  withZ,
} from './schema.ts';

function idsArg(): ReturnType<typeof arraySchema> {
  return arraySchema(
    integerSchema('Exact solid body entity id from list_entities.', { minimum: 0 }),
    'One or more exact solid body ids.',
    { minItems: 1 },
  );
}

async function newIdsSince(driver: ReturnType<typeof driverFor>, before: OutlinerSnapshot): Promise<readonly number[]> {
  const after = await driver.outliner();
  return driver.newEntityIds(before, after);
}

async function waitForEntityCount(
  driver: ReturnType<typeof driverFor>,
  baseline: { readonly entityCount: number | null; readonly failSeq: number },
  expected: number,
  label: string,
  timeoutMs: number,
): Promise<void> {
  await driver.waitFor(
    state => state.tool === null && state.entityCount === expected,
    label,
    { timeoutMs, failSeq: baseline.failSeq },
  );
}

function createBoxMassTool(): AgentToolSpec {
  return {
    name: 'create_box_mass',
    description:
      'Create one axis-aligned box mass in model space: draw a closed rectangle profile '
      + '(origin, width, depth in X/Y) and extrude it upward (or downward for a negative '
      + 'height) by height. Uses the exact solid modeler through EXTRUDE. Returns the '
      + 'profile id and the new solid body id; the profile stays in the drawing so it can '
      + 'be edited/extruded again.',
    parameters: objectSchema({
      origin: point2Schema('Rectangle corner [x, y] in drawing units.'),
      width: numberSchema('Rectangle size along +X (non-zero).'),
      depth: numberSchema('Rectangle size along +Y (non-zero).'),
      height: numberSchema('Extrusion distance along Z (positive up, negative down; non-zero).'),
    }, ['origin', 'width', 'depth', 'height']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const origin = requirePoint2(args, 'origin');
      const width = requireNumber(args, 'width');
      const depth = requireNumber(args, 'depth');
      const height = requireNumber(args, 'height');
      if (width === 0 || depth === 0) {
        throw new Error('agent.invalid_args: width and depth must be non-zero');
      }
      if (height === 0) {
        throw new Error('agent.invalid_args: height must be non-zero');
      }
      const driver = driverFor(context);
      const before = await driver.outliner();
      const rectStarted = await driver.beginTool('RECTANG', 'draw.rectang');
      const rectBaseline = baselineOf(rectStarted);
      await driver.capturePoint(withZ(origin), 1);
      await driver.capturePoint(withZ([origin[0] + width, origin[1] + depth]), 2);
      const rectStatus = await driver.confirmTool(rectBaseline, { requireEntityChange: true });
      const profileIds = await newIdsSince(driver, before);
      if (profileIds.length === 0) {
        throw new Error('agent.selection_missing: rectangle was created but no new entity id was found');
      }
      await driver.selectEntities([profileIds[0]]);
      const extrudeStarted = await driver.beginTool('EXTRUDE', 'draw.extrude');
      const extrudeBaseline = baselineOf(extrudeStarted);
      await driver.setToolParameter('extrudeDistance', height);
      const extrudeStatus = await driver.confirmTool(extrudeBaseline, { requireEntityChange: true });
      const allNew = await newIdsSince(driver, before);
      const bodies = allNew.filter(id => id !== profileIds[0]);
      return {
        text: pretty({
          ok: true,
          profileIds,
          bodyIds: bodies,
          entityCount: extrudeStatus.entityCount,
          rectangle: { origin, width, depth },
          height,
        }),
      };
    },
  };
}

function extrudeProfileTool(): AgentToolSpec {
  return {
    name: 'extrude_profile',
    description:
      'Extrude selected closed planar profile entities (closed LINE chain, closed straight '
      + 'LWPOLYLINE/rectangle/polygon, or one CIRCLE) into an exact solid by distance. '
      + 'Pass ids to select them first, or omit ids to use the current selection. '
      + 'Positive distance extrudes along +Z.',
    parameters: objectSchema({
      ids: idsArg(),
      distance: numberSchema('Extrusion distance along Z (non-zero).'),
    }, ['distance']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const distance = requireNumber(args, 'distance');
      if (distance === 0) throw new Error('agent.invalid_args: distance must be non-zero');
      const driver = driverFor(context);
      let selected: readonly number[];
      if (args['ids'] !== undefined) {
        selected = requireIdList(args, 'ids');
        await driver.selectEntities(selected);
      } else {
        selected = await driver.currentSelectionIds();
        if (selected.length === 0) {
          throw new Error('agent.invalid_args: pass ids or select a closed profile first');
        }
      }
      const before = await driver.outliner();
      const started = await driver.beginTool('EXTRUDE', 'draw.extrude');
      const baseline = baselineOf(started);
      await driver.setToolParameter('extrudeDistance', distance);
      const status = await driver.confirmTool(baseline, { requireEntityChange: true });
      const created = await newIdsSince(driver, before);
      return {
        text: pretty({
          ok: true,
          profileIds: selected,
          bodyIds: created,
          distance,
          entityCount: status.entityCount,
        }),
      };
    },
  };
}

function booleanBodiesTool(): AgentToolSpec {
  return {
    name: 'boolean_bodies',
    description:
      'Run UNION, SUBTRACT or INTERSECT on two or more exact solid body ids. SUBTRACT '
      + 'removes every later id from the first id (the first id is the minuend). '
      + 'Booleans run as a background job; this tool waits until the operand bodies '
      + 'collapse into one body or reports the failure.',
    parameters: objectSchema({
      ids: arraySchema(
        integerSchema('Exact solid body entity id.', { minimum: 0 }),
        'Operand body ids in order. SUBTRACT uses ids[0] as the minuend.',
        { minItems: 2 },
      ),
      operation: stringSchema('Boolean operation.', { enum: ['union', 'subtract', 'intersect'] }),
    }, ['ids', 'operation']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const ids = requireIdList(args);
      if (ids.length < 2) throw new Error('agent.invalid_args: a boolean needs at least two body ids');
      const operation = requireString(args, 'operation').toLowerCase();
      const command = operation === 'union' ? 'UNION'
        : operation === 'subtract' ? 'SUBTRACT'
          : operation === 'intersect' ? 'INTERSECT' : null;
      if (command === null) {
        throw new Error('agent.invalid_args: operation must be union, subtract or intersect');
      }
      const driver = driverFor(context);
      const before = await driver.outliner();
      await driver.selectEntities(ids);
      const baselineStatus = await driver.status();
      const baseline = baselineOf(baselineStatus);
      await driver.runCommand(command, { timeoutMs: 5000 });
      const status = await driver.waitForBoolean(baseline, ids.length, 30000);
      const created = await newIdsSince(driver, before);
      return {
        text: pretty({
          ok: true,
          operation,
          operands: ids,
          bodyIds: created,
          entityCount: status.entityCount,
        }),
      };
    },
  };
}

function createPyramidTool(): AgentToolSpec {
  return {
    name: 'create_pyramid',
    description:
      'Create a regular n-gon pyramid (or frustum) through the typed PYRAMID command. '
      + 'The base centre is on the current elevation plane (usually z=0).',
    parameters: objectSchema({
      sides: integerSchema('Number of base sides (3..1024).', { minimum: 3 }),
      center: point2Schema('Base centre [x, y].'),
      radius: numberSchema('Base circumradius/inscribed radius in drawing units.', { exclusiveMinimum: 0 }),
      height: numberSchema('Pyramid height (positive).', { exclusiveMinimum: 0 }),
      topRadius: numberSchema('Optional top truncation radius (default apex).', { minimum: 0 }),
      circumscribed: booleanSchema('Interpret radius as circumscribed (default inscribed).'),
    }, ['sides', 'center', 'radius', 'height']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const sides = requireNumber(args, 'sides');
      if (!Number.isInteger(sides) || sides < 3 || sides > 1024) {
        throw new Error('agent.invalid_args: sides must be an integer in 3..1024');
      }
      const center = requirePoint2(args, 'center');
      const radius = requireNumber(args, 'radius', { positive: true });
      const height = requireNumber(args, 'height', { positive: true });
      const circumscribed = optionalBoolean(args, 'circumscribed', false);
      const topRadius = optionalNumber(args, 'topRadius', Number.NaN);
      const pieces = [
        'PYRAMID',
        circumscribed ? 'CIRCUMSCRIBED' : 'INSCRIBED',
        String(sides),
        String(center[0]),
        String(center[1]),
        String(radius),
        String(height),
      ];
      if (Number.isFinite(topRadius)) pieces.push(String(topRadius));
      const driver = driverFor(context);
      const before = await driver.outliner();
      const baselineStatus = await driver.status();
      const baseline = baselineOf(baselineStatus);
      const expected = baseline.entityCount === null ? null : baseline.entityCount + 1;
      const status = await driver.runCommand(pieces.join(' '), {
        predicate: state => expected === null || state.entityCount === expected,
      });
      const created = await newIdsSince(driver, before);
      return {
        text: pretty({ ok: true, command: pieces.join(' '), createdIds: created, entityCount: status.entityCount }),
      };
    },
  };
}

function make2dTool(): AgentToolSpec {
  return {
    name: 'make_2d',
    description:
      'Project the 3D model to 2D flat geometry with MAKE2D (hidden-line removal). '
      + 'Direction is TOP/BOTTOM/FRONT/BACK/RIGHT/LEFT; FINAL/HIDDEN/BOTH selects visible, '
      + 'hidden, or both line sets. Runs as a background job; waits for completion.',
    parameters: objectSchema({
      direction: stringSchema('Projection direction.', { enum: ['TOP', 'BOTTOM', 'FRONT', 'BACK', 'RIGHT', 'LEFT'] }),
      cut: numberSchema('Optional cut coordinate along the view axis.'),
      hidden: stringSchema('Line set to write.', { enum: ['VISIBLE', 'HIDDEN', 'BOTH'] }),
    }),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const direction = optionalString(args, 'direction');
      const hidden = optionalString(args, 'hidden');
      const cut = args['cut'];
      const pieces = ['MAKE2D'];
      if (direction !== null) {
        const token = direction.toUpperCase();
        if (!['TOP', 'BOTTOM', 'FRONT', 'BACK', 'RIGHT', 'LEFT'].includes(token)) {
          throw new Error('agent.invalid_args: direction must be TOP/BOTTOM/FRONT/BACK/RIGHT/LEFT');
        }
        pieces.push(token);
      }
      if (cut !== undefined && cut !== null) {
        if (typeof cut !== 'number' || !Number.isFinite(cut)) {
          throw new Error('agent.invalid_args: cut must be a finite number');
        }
        pieces.push('CUT', String(cut));
      }
      if (hidden !== null) {
        const token = hidden.toUpperCase();
        if (!['VISIBLE', 'HIDDEN', 'BOTH'].includes(token)) {
          throw new Error('agent.invalid_args: hidden must be VISIBLE/HIDDEN/BOTH');
        }
        pieces.push(token);
      }
      const driver = driverFor(context);
      const before = await driver.outliner();
      const baselineStatus = await driver.status();
      const baseline = baselineOf(baselineStatus);
      const ack = await context.invoke<Record<string, unknown>>('cad_command', { command: pieces.join(' ') });
      if (ack?.['accepted'] !== true) throw new Error('agent.invalid_args: MAKE2D was not accepted');
      const status = await driver.waitForMake2d(baseline, 60000);
      const created = await newIdsSince(driver, before);
      return {
        text: pretty({
          ok: true,
          command: pieces.join(' '),
          createdIds: created,
          entityCount: status.entityCount,
          notice: status.error,
        }),
      };
    },
  };
}

async function waitMaterials(
  context: AgentToolContext,
  predicate: (rows: readonly Record<string, unknown>[]) => boolean,
  label: string,
): Promise<readonly Record<string, unknown>[]> {
  const now = context.now ?? (() => Date.now());
  const deadline = now() + 4000;
  while (true) {
    const raw = await context.invoke<Record<string, unknown>>('cad_materials');
    const rows = Array.isArray(raw?.['materials'])
      ? (raw['materials'] as unknown[]).filter(
        (item): item is Record<string, unknown> => item !== null && typeof item === 'object' && !Array.isArray(item),
      )
      : [];
    if (predicate(rows)) return rows;
    if (now() >= deadline) throw new Error(`agent.wait_timeout: ${label}`);
    await (context.sleep ? context.sleep(25) : new Promise(resolve => { setTimeout(resolve, 25); }));
  }
}

function listMaterialsTool(): AgentToolSpec {
  return {
    name: 'list_materials',
    description:
      'Read the document material table through cad_materials: material names, colours, '
      + 'transparency, texture keys and assigned entity/face ids. Read-only.',
    parameters: objectSchema({}),
    handler: async (_rawArgs, context) => {
      const raw = await context.invoke<Record<string, unknown>>('cad_materials');
      return { text: pretty(raw) };
    },
  };
}

function paintEntitiesTool(): AgentToolSpec {
  return {
    name: 'paint_entities',
    description:
      'Assign a material to the given entity ids with PAINT <material>. The material '
      + 'resolves against the document table and then the built-in palette; a new '
      + 'document material is created on first use. Waits until cad_materials reports '
      + 'the assignment.',
    parameters: objectSchema({
      ids: idsArg(),
      material: stringSchema('Material name (e.g. Red, Glass, Wood, or a document material).', { minLength: 1, maxLength: 128 }),
    }, ['ids', 'material']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const ids = requireIdList(args);
      const material = requireString(args, 'material').trim();
      if (/[\r\n]/.test(material)) throw new Error('agent.invalid_args: material must be one line');
      const driver = driverFor(context);
      await driver.selectEntities(ids);
      await driver.runCommand(`PAINT ${material}`);
      await waitMaterials(context, rows => {
        const row = rows.find(item => item['name'] === material);
        if (!row) return false;
        const entities = Array.isArray(row['entities'])
          ? (row['entities'] as unknown[]).filter((id): id is number => typeof id === 'number')
          : [];
        return ids.every(id => entities.includes(id));
      }, `PAINT ${material}`);
      return { text: pretty({ ok: true, material, ids }) };
    },
  };
}

function sceneTool(): AgentToolSpec {
  return {
    name: 'scene',
    description:
      'Manage named scenes: SAVE <name>, RESTORE <name>, DELETE <name>, or LIST. '
      + 'LIST returns cad_scenes rows; the others wrap the SCENE command.',
    parameters: objectSchema({
      action: stringSchema('Scene action.', { enum: ['save', 'restore', 'delete', 'list'] }),
      name: stringSchema('Scene name (required for save/restore/delete).', { minLength: 1, maxLength: 128 }),
    }, ['action']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const action = requireString(args, 'action').toLowerCase();
      if (action === 'list') {
        const raw = await context.invoke<Record<string, unknown>>('cad_scenes');
        return { text: pretty(raw) };
      }
      if (!['save', 'restore', 'delete'].includes(action)) {
        throw new Error('agent.invalid_args: action must be save, restore, delete or list');
      }
      const name = requireString(args, 'name').trim();
      if (name.includes('\n') || name.includes('\r')) throw new Error('agent.invalid_args: scene name must be one line');
      const driver = driverFor(context);
      await driver.runCommand(`SCENE ${action.toUpperCase()} ${name}`);
      return { text: pretty({ ok: true, action, name }) };
    },
  };
}

export const CONCEPT_MASSING_TOOLS: readonly AgentToolSpec[] = Object.freeze([
  createBoxMassTool(),
  extrudeProfileTool(),
  booleanBodiesTool(),
  createPyramidTool(),
]);

export const CONCEPT_PRESENTATION_TOOLS: readonly AgentToolSpec[] = Object.freeze([
  make2dTool(),
  listMaterialsTool(),
  paintEntitiesTool(),
  sceneTool(),
]);
