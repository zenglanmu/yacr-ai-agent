// The domain-independent core tool pack: camera reads/writes, standard views,
// screenshot capture, and a read-only scene summary. These names and schemas are
// stable across application domains; everything else is disclosed by packs.

import { CadDriverError, type CadCameraView } from './cad-driver.ts';
import { driverFor } from './domains/primitives.ts';
import {
  argsObject,
  booleanSchema,
  objectSchema,
  optionalBoolean,
  optionalString,
  point3Schema,
  pretty,
  requireString,
  stringSchema,
} from './domains/schema.ts';
import type { AgentToolContext, AgentToolPack, AgentToolResult, AgentToolSpec } from './types.ts';

const VIEW_PRESETS = ['overview', 'plan', 'front', 'back', 'left', 'right'] as const;
const STANDARD_VIEWS = ['top', 'bottom', 'front', 'back', 'left', 'right', 'isometric'] as const;

function triple(value: unknown, name: string): readonly [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3
    || value.some(item => typeof item !== 'number' || !Number.isFinite(item))) {
    throw new Error(`agent.invalid_args: ${name} must be [x, y, z]`);
  }
  return [value[0] as number, value[1] as number, value[2] as number];
}

function cameraFromArgs(args: Record<string, unknown>): CadCameraView {
  const eye = triple(args['eye'], 'eye');
  const target = triple(args['target'], 'target');
  const up = triple(args['up'], 'up');
  const mode = args['mode'];
  if (mode !== '2d' && mode !== '3d') {
    throw new Error('agent.invalid_args: mode must be "2d" or "3d"');
  }
  const projection = args['projection'];
  if (projection === null || typeof projection !== 'object' || Array.isArray(projection)) {
    throw new Error('agent.invalid_args: projection must be an object');
  }
  const raw = projection as Record<string, unknown>;
  if (raw['kind'] === 'orthographic') {
    if (typeof raw['scale'] !== 'number' || !Number.isFinite(raw['scale']) || raw['scale'] <= 0) {
      throw new Error('agent.invalid_args: orthographic projection needs a positive scale');
    }
    return {
      eye, target, up, mode,
      projection: { kind: 'orthographic', scale: raw['scale'] },
    };
  }
  if (raw['kind'] === 'perspective') {
    const fov = raw['verticalFovRadians'];
    if (typeof fov !== 'number' || !Number.isFinite(fov) || fov <= 0) {
      throw new Error('agent.invalid_args: perspective projection needs positive verticalFovRadians');
    }
    return {
      eye, target, up, mode,
      projection: { kind: 'perspective', verticalFovRadians: fov },
    };
  }
  throw new Error('agent.invalid_args: projection.kind must be orthographic or perspective');
}

function settledFailure(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

async function readSafely<T>(label: string, run: () => Promise<T>): Promise<{ readonly value?: T; readonly error?: string }> {
  try {
    return { value: await run() };
  } catch (error) {
    return { error: `${label}: ${settledFailure(error)}` };
  }
}

function getCameraTool(): AgentToolSpec {
  return {
    name: 'get_camera',
    description:
      'Read the current settable camera from the host (eye, target, up, projection, mode) '
      + 'through EditorInput.editor.camera. The returned object can be passed back to set_camera.',
    parameters: objectSchema({}),
    handler: async (_rawArgs, context) => {
      const driver = driverFor(context);
      const camera = await driver.readCamera();
      return { text: pretty({ ok: true, camera }) };
    },
  };
}

function setCameraTool(): AgentToolSpec {
  return {
    name: 'set_camera',
    description:
      'Place the camera either with a fitted preset (overview/plan/front/back/left/right) '
      + 'or with an absolute camera object: eye/target/up [x,y,z], projection '
      + '{kind:"orthographic",scale} or {kind:"perspective",verticalFovRadians}, and mode '
      + '"2d" or "3d" (2d requires orthographic, 3d requires perspective). For an '
      + 'orthographic camera, scale is world units per pixel: smaller values zoom in. '
      + 'Waits until the host reports the new camera.',
    parameters: objectSchema({
      preset: stringSchema('Fitted preset (use instead of the camera fields).', { enum: [...VIEW_PRESETS] }),
      eye: point3Schema('Absolute eye point [x, y, z].'),
      target: point3Schema('Absolute target point [x, y, z].'),
      up: point3Schema('Up vector [x, y, z] (not parallel to the view direction).'),
      projection: {
        type: 'object',
        description: 'Camera projection: {kind:"orthographic",scale} or {kind:"perspective",verticalFovRadians}.',
        properties: {
          kind: { type: 'string', enum: ['orthographic', 'perspective'] },
          scale: { type: 'number' },
          verticalFovRadians: { type: 'number' },
        },
        required: ['kind'],
        additionalProperties: false,
      },
      mode: stringSchema('View mode (must agree with projection).', { enum: ['2d', '3d'] }),
    }),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const driver = driverFor(context);
      const preset = optionalString(args, 'preset');
      if (preset !== null) {
        if (!(VIEW_PRESETS as readonly string[]).includes(preset)) {
          throw new Error(`agent.invalid_args: preset must be one of ${VIEW_PRESETS.join(', ')}`);
        }
        const camera = await driver.setCamera(preset);
        return { text: pretty({ ok: true, preset, camera }) };
      }
      if (args['eye'] === undefined) {
        throw new Error('agent.invalid_args: provide preset or all camera fields');
      }
      const camera = cameraFromArgs(args);
      const applied = await driver.setCamera(camera);
      return { text: pretty({ ok: true, camera: applied }) };
    },
  };
}

function standardViewTool(): AgentToolSpec {
  return {
    name: 'standard_view',
    description:
      'Switch to a standard view through cad_standard_view: top (2D plan), bottom, front, '
      + 'back, left, right or isometric. Waits for the reported view mode.',
    parameters: objectSchema({
      view: stringSchema('Standard view name.', { enum: [...STANDARD_VIEWS] }),
    }, ['view']),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const view = requireString(args, 'view').toLowerCase();
      if (!(STANDARD_VIEWS as readonly string[]).includes(view)) {
        throw new Error(`agent.invalid_args: view must be one of ${STANDARD_VIEWS.join(', ')}`);
      }
      const driver = driverFor(context);
      await driver.standardView(view);
      return { text: pretty({ ok: true, view }) };
    },
  };
}

function captureViewTool(): AgentToolSpec {
  return {
    name: 'capture_view',
    description:
      'Capture the current CAD viewport as a lossless PNG and return it as an image the '
      + 'assistant can see, together with physical pixel dimensions. This is the primary '
      + 'feedback loop: change geometry/camera, call capture_view, compare, then adjust. '
      + 'full=true requests the full-window composite (Linux native only; other carriers '
      + 'refuse explicitly).',
    parameters: objectSchema({
      full: booleanSchema('Request the full-window composite capture instead of CAD-only (default false).'),
    }),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const full = optionalBoolean(args, 'full', false);
      const driver = driverFor(context);
      const capture = await driver.capture(full);
      const metadata: Record<string, unknown> = {
        ok: true,
        width: capture.width,
        height: capture.height,
        mode: full ? 'full-window' : 'cad-viewport',
      };
      try {
        metadata['camera'] = await driver.readCamera();
      } catch (error) {
        metadata['cameraError'] = settledFailure(error);
      }
      const result: AgentToolResult = {
        text: pretty(metadata),
        images: [{ data: capture.pngBase64, mimeType: 'image/png' }],
      };
      return result;
    },
  };
}

function inspectSceneTool(): AgentToolSpec {
  return {
    name: 'inspect_scene',
    description:
      'Read a compact scene snapshot: document label/domain/loading state, entity count, '
      + 'current selection, camera, outliner entity rows, and layers. Read-only; individual '
      + 'reads that the carrier does not support are reported as named errors rather than '
      + 'failing the whole snapshot.',
    parameters: objectSchema({
      entityLimit: { type: 'integer', minimum: 1, maximum: 1024, description: 'Maximum outliner entity rows (default 120).' },
    }),
    handler: async (rawArgs, context) => {
      const args = argsObject(rawArgs);
      const limitRaw = args['entityLimit'];
      const limit = typeof limitRaw === 'number' && Number.isFinite(limitRaw)
        ? Math.min(1024, Math.max(1, Math.floor(limitRaw)))
        : 120;
      const driver = driverFor(context);
      const [status, camera, outliner, layers, selection] = await Promise.all([
        readSafely('status', () => driver.status()),
        readSafely('camera', () => driver.readCamera()),
        readSafely('outliner', () => driver.outliner()),
        readSafely('layers', () => driver.layers()),
        readSafely('selection', () => driver.currentSelectionIds()),
      ]);
      const errors = [status, camera, outliner, layers, selection]
        .map(entry => entry.error)
        .filter((entry): entry is string => entry !== undefined);
      const statusValue = status.value;
      const outlinerValue = outliner.value;
      return {
        text: pretty({
          document: statusValue === undefined
            ? null
            : {
              label: statusValue.documentLabel,
              domain: statusValue.domain,
              loading: statusValue.loading,
              entityCount: statusValue.entityCount,
              error: statusValue.error,
              make2dRunning: statusValue.make2dProgress !== null,
              activeTool: statusValue.tool?.key ?? null,
              modalPopup: statusValue.popup?.modal === true ? statusValue.popup.kind : null,
            },
          selection: selection.value ?? null,
          camera: camera.value ?? null,
          entities: outlinerValue === undefined
            ? null
            : {
              revision: outlinerValue.revision,
              total: outlinerValue.total,
              truncated: outlinerValue.truncated || outlinerValue.rows.length > limit,
              rows: outlinerValue.rows.slice(0, limit).map(row => ({
                id: row.id,
                kind: row.kind,
                label: row.label,
                depth: row.depth,
                hidden: row.hidden,
                selectable: row.selectable,
                selectIds: row.selectIds,
              })),
            },
          layers: layers.value ?? null,
          errors,
        }),
      };
    },
  };
}

export const CORE_PACK: AgentToolPack = Object.freeze({
  id: 'core',
  title: 'View, camera and capture',
  summary:
    'Universal tools shared by every domain: read/set the camera, switch standard views, '
    + 'capture a viewport screenshot, and inspect the scene.',
  tools: Object.freeze([
    getCameraTool(),
    setCameraTool(),
    standardViewTool(),
    captureViewTool(),
    inspectSceneTool(),
  ]),
});

/** Re-exported for tests/UI diagnostics. */
export const UNIVERSAL_TOOL_NAMES: readonly string[] = Object.freeze(
  CORE_PACK.tools.map(tool => tool.name),
);

/** Check a captured result has a valid image body (defensive; used by tests). */
export function validCaptureImage(capture: { readonly pngBase64: string }): boolean {
  return capture.pngBase64.length > 16;
}

/** Kept for the error type import so consumers can narrow driver failures. */
export { CadDriverError };
