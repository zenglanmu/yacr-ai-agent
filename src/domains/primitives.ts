// Shared 2D primitive tools for the cad2d and concept domains.
//
// Every tool drives the real host capture tools (LINE/PLINE/RECTANG/CIRCLE/ARC/
// TEXT/DIMLINEAR) through `CadDriver`, waiting on observable status between
// steps. The tool descriptions are model-facing; no React or UI copy lives here.

import { createCadDriver } from '../cad-driver.ts';
import type { CadDriver, CadStatusSnapshot, OutlinerSnapshot } from '../cad-driver.ts';
import type { AgentToolContext, AgentToolResult, AgentToolSpec } from '../types.ts';
import {
  argsObject,
  booleanSchema,
  numberSchema,
  objectSchema,
  optionalBoolean,
  optionalNumber,
  point2ListSchema,
  point2Schema,
  pretty,
  requireNumber,
  requirePoint2,
  requirePoint2List,
  requireString,
  stringSchema,
  withZ,
} from './schema.ts';

export function driverFor(context: AgentToolContext): CadDriver {
  return createCadDriver({
    invoke: context.invoke,
    sleep: context.sleep,
    now: context.now,
  });
}

export function failSeqOf(status: CadStatusSnapshot): number {
  let max = 0;
  for (const entry of status.commandLog) if (entry.sequence > max) max = entry.sequence;
  return max;
}

export function baselineOf(status: CadStatusSnapshot): {
  readonly entityCount: number | null;
  readonly failSeq: number;
} {
  return { entityCount: status.entityCount, failSeq: failSeqOf(status) };
}

export async function createdResult(
  driver: CadDriver,
  before: OutlinerSnapshot,
  status: CadStatusSnapshot,
  extra: Record<string, unknown> = {},
): Promise<AgentToolResult> {
  const after = await driver.outliner();
  const created = await driver.newEntityIds(before, after);
  return {
    text: pretty({
      ok: true,
      createdIds: created,
      entityCount: status.entityCount,
      revision: after.revision,
      ...extra,
    }),
  };
}

const pointsArg = point2ListSchema(
  'World points [x, y] in drawing units, in capture order.',
  2,
);

function lineTool(): AgentToolSpec {
  return {
    name: 'draw_line',
    description:
      'Draw a line/polyline chain from exact world points through the LINE capture. '
      + 'closed=true closes the chain back to the first point (commits immediately); '
      + 'closed=false commits an open chain on CONFIRM. Returns created entity ids.',
    parameters: objectSchema({
      points: pointsArg,
      closed: booleanSchema('Close the chain back to the first point (default false).'),
    }, ['points']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const points = requirePoint2List(args, 'points', 2);
      const closed = optionalBoolean(args, 'closed', false);
      const driver = driverFor(context);
      const before = await driver.outliner();
      const started = await driver.beginTool('LINE', 'draw.line');
      const baseline = baselineOf(started);
      for (let index = 0; index < points.length; index += 1) {
        await driver.capturePoint(withZ(points[index]), index + 1);
      }
      const status = closed
        ? await driver.closeLine(baseline)
        : await driver.confirmTool(baseline, { requireEntityChange: true });
      return createdResult(driver, before, status, {
        command: 'LINE',
        points: points.length,
        closed,
      });
    },
  };
}

function polylineTool(): AgentToolSpec {
  return {
    name: 'draw_polyline',
    description:
      'Draw one open PLINE (polyline) from exact world points. The PLINE capture always '
      + 'commits an open polyline; use draw_line with closed=true for a closed chain. '
      + 'Returns created entity ids.',
    parameters: objectSchema({
      points: pointsArg,
    }, ['points']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const points = requirePoint2List(args, 'points', 2);
      const driver = driverFor(context);
      const before = await driver.outliner();
      const started = await driver.beginTool('PLINE', 'draw.polyline');
      const baseline = baselineOf(started);
      for (let index = 0; index < points.length; index += 1) {
        await driver.capturePoint(withZ(points[index]), index + 1);
      }
      const status = await driver.confirmTool(baseline, { requireEntityChange: true });
      return createdResult(driver, before, status, {
        command: 'PLINE',
        points: points.length,
      });
    },
  };
}

function rectangleTool(): AgentToolSpec {
  return {
    name: 'draw_rectangle',
    description:
      'Draw an axis-aligned closed rectangle (LWPOLYLINE) from one corner, width and '
      + 'height, using the RECTANG capture. Use the returned id for selection/extrusion.',
    parameters: objectSchema({
      origin: point2Schema('One corner [x, y] in drawing units.'),
      width: numberSchema('Signed width along +X; must not be zero.'),
      height: numberSchema('Signed height along +Y; must not be zero.'),
    }, ['origin', 'width', 'height']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const origin = requirePoint2(args, 'origin');
      const width = requireNumber(args, 'width');
      const height = requireNumber(args, 'height');
      if (width === 0 || height === 0) {
        throw new Error('agent.invalid_args: width and height must be non-zero');
      }
      const driver = driverFor(context);
      const before = await driver.outliner();
      const started = await driver.beginTool('RECTANG', 'draw.rectang');
      const baseline = baselineOf(started);
      await driver.capturePoint(withZ(origin), 1);
      await driver.capturePoint(withZ([origin[0] + width, origin[1] + height]), 2);
      const status = await driver.confirmTool(baseline, { requireEntityChange: true });
      return createdResult(driver, before, status, {
        command: 'RECTANG',
        origin,
        width,
        height,
        closed: true,
      });
    },
  };
}

function circleTool(): AgentToolSpec {
  return {
    name: 'draw_circle',
    description:
      'Draw a circle from an exact centre and positive radius through the CIRCLE capture. '
      + 'Returns the created entity id.',
    parameters: objectSchema({
      center: point2Schema('Circle centre [x, y].'),
      radius: numberSchema('Positive radius in drawing units.', { exclusiveMinimum: 0 }),
    }, ['center', 'radius']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const center = requirePoint2(args, 'center');
      const radius = requireNumber(args, 'radius', { positive: true });
      const driver = driverFor(context);
      const before = await driver.outliner();
      const started = await driver.beginTool('CIRCLE', 'draw.circle');
      const baseline = baselineOf(started);
      await driver.capturePoint(withZ(center), 1);
      await driver.capturePoint(withZ([center[0] + radius, center[1]]), 2);
      const status = await driver.confirmTool(baseline, { requireEntityChange: true });
      return createdResult(driver, before, status, {
        command: 'CIRCLE',
        center,
        radius,
      });
    },
  };
}

function arcTool(): AgentToolSpec {
  return {
    name: 'draw_arc',
    description:
      'Draw an arc through three exact world points: start, a point on the arc, and end.',
    parameters: objectSchema({
      start: point2Schema('Arc start point [x, y].'),
      pointOnArc: point2Schema('A point lying on the arc [x, y].'),
      end: point2Schema('Arc end point [x, y].'),
    }, ['start', 'pointOnArc', 'end']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const start = requirePoint2(args, 'start');
      const onArc = requirePoint2(args, 'pointOnArc');
      const end = requirePoint2(args, 'end');
      const driver = driverFor(context);
      const before = await driver.outliner();
      const started = await driver.beginTool('ARC', 'draw.arc');
      const baseline = baselineOf(started);
      await driver.capturePoint(withZ(start), 1);
      await driver.capturePoint(withZ(onArc), 2);
      await driver.capturePoint(withZ(end), 3);
      const status = await driver.confirmTool(baseline, { requireEntityChange: true });
      return createdResult(driver, before, status, {
        command: 'ARC',
        start,
        pointOnArc: onArc,
        end,
      });
    },
  };
}

function textTool(): AgentToolSpec {
  return {
    name: 'draw_text',
    description:
      'Draw one single-line TEXT at an exact insertion point. Optional height sets the '
      + 'session textHeight parameter before insertion (drawing units).',
    parameters: objectSchema({
      position: point2Schema('Text insertion point [x, y].'),
      text: stringSchema('Text content (single line, at most 1024 characters).', { minLength: 1, maxLength: 1024 }),
      height: numberSchema('Optional text height in drawing units (positive).', { exclusiveMinimum: 0 }),
    }, ['position', 'text']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const position = requirePoint2(args, 'position');
      const text = requireString(args, 'text');
      if (text.includes('\n') || text.includes('\r')) {
        throw new Error('agent.invalid_args: draw_text accepts a single line of text');
      }
      const height = optionalNumber(args, 'height', 0);
      if (args['height'] !== undefined && height <= 0) {
        throw new Error('agent.invalid_args: height must be > 0');
      }
      const driver = driverFor(context);
      const before = await driver.outliner();
      const started = await driver.beginTool('TEXT', 'draw.text');
      if (args['height'] !== undefined) {
        await driver.setToolParameter('textHeight', height);
      }
      await driver.capturePoint(withZ(position), 1);
      const textReady = await driver.waitFor(
        state => state.tool?.awaitingText === true,
        'TEXT awaiting text',
        { failSeq: failSeqOf(started) },
      );
      const baseline = {
        entityCount: textReady.entityCount,
        failSeq: failSeqOf(textReady),
      };
      const status = await driver.sendToolText(text, baseline);
      return createdResult(driver, before, status, {
        command: 'TEXT',
        position,
        text,
      });
    },
  };
}

function linearDimensionTool(): AgentToolSpec {
  return {
    name: 'draw_linear_dimension',
    description:
      'Draw one linear dimension between two measured points with a dimension-line '
      + 'location, through the DIMLINEAR capture.',
    parameters: objectSchema({
      first: point2Schema('First measured point [x, y].'),
      second: point2Schema('Second measured point [x, y].'),
      location: point2Schema('Dimension-line location [x, y].'),
    }, ['first', 'second', 'location']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const first = requirePoint2(args, 'first');
      const second = requirePoint2(args, 'second');
      const location = requirePoint2(args, 'location');
      const driver = driverFor(context);
      const before = await driver.outliner();
      const started = await driver.beginTool('DIMLINEAR', 'draw.dimlinear');
      const baseline = baselineOf(started);
      await driver.capturePoint(withZ(first), 1);
      await driver.capturePoint(withZ(second), 2);
      await driver.capturePoint(withZ(location), 3);
      const status = await driver.confirmTool(baseline, { requireEntityChange: true });
      return createdResult(driver, before, status, {
        command: 'DIMLINEAR',
        first,
        second,
        location,
      });
    },
  };
}

/** The shared 2D drawing tools. */
export const DRAWING_TOOLS: readonly AgentToolSpec[] = Object.freeze([
  lineTool(),
  polylineTool(),
  rectangleTool(),
  circleTool(),
  arcTool(),
  textTool(),
  linearDimensionTool(),
]);

