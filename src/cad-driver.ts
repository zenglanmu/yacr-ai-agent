// A thin asynchronous driver over the existing CAD wire commands.
//
// The agent cannot click or wait like a human, and on the desktop carriers every
// write is queued onto the owner tick (ack = queued, not done). This module owns
// the one rule every tool follows: change one thing, poll `cad_status` until the
// expected state is observable, then send the dependent call. Tools built on it
// never assume a batch landed in order.
//
// It also owns the small normalizers the tools need (status/tool/selection/
// outliner/capture/camera shapes). Nothing here imports React or pi-ai.

import type { AgentInvoke } from './types.ts';

interface RecordValue {
  readonly [key: string]: unknown;
}

function record(value: unknown): RecordValue | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as RecordValue
    : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** One active-tool snapshot from `cad_status.tool`. */
export interface ToolSnapshot {
  readonly key: string;
  readonly points: number;
  readonly ready: boolean;
  readonly openEnded: boolean;
  readonly awaitingText: boolean;
  readonly params: Readonly<Record<string, unknown>>;
}

/** One command-log entry as the driver inspects it. */
export interface CommandLogEntry {
  readonly sequence: number;
  readonly kind: 'command' | 'result' | 'error' | string;
  readonly command: string | null;
  readonly code: string | null;
}

/** The subset of `cad_status` the agent driver reads. */
export interface CadStatusSnapshot {
  readonly raw: RecordValue;
  readonly documentLabel: string | null;
  readonly entityCount: number | null;
  readonly error: string | null;
  readonly selectionCount: number;
  readonly selectionEmpty: boolean;
  readonly tool: ToolSnapshot | null;
  readonly popup: { readonly kind: string; readonly modal: boolean } | null;
  readonly commandLog: readonly CommandLogEntry[];
  readonly domain: string | null;
  readonly loading: boolean;
  readonly make2dProgress: unknown;
  readonly view: RecordValue | null;
}

/** One `cad_outliner` row. */
export interface OutlinerRow {
  readonly kind: string;
  readonly id: number;
  readonly label: string;
  readonly depth: number;
  readonly hidden: boolean;
  readonly selectable: boolean;
  readonly selectIds: readonly number[];
}

/** One `cad_outliner` answer. */
export interface OutlinerSnapshot {
  readonly revision: number;
  readonly rows: readonly OutlinerRow[];
  readonly total: number;
  readonly truncated: boolean;
}

/** The settable camera shape both `editor.camera` and `cad_set_view` use. */
export interface CadCameraView {
  readonly eye: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly up: readonly [number, number, number];
  readonly projection:
    | { readonly kind: 'orthographic'; readonly scale: number }
    | { readonly kind: 'perspective'; readonly verticalFovRadians: number };
  readonly mode: '2d' | '3d';
}

/** One captured CAD frame. */
export interface CadCapture {
  readonly width: number;
  readonly height: number;
  readonly pngBase64: string;
}

export interface CadDriverOptions {
  readonly invoke: AgentInvoke;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly pollMs?: number;
  readonly timeoutMs?: number;
}

/** Named refusal; message is always a stable prefix plus detail. */
export class CadDriverError extends Error {
  readonly code: string;
  constructor(code: string, detail = '') {
    super(detail === '' ? code : `${code}: ${detail}`);
    this.name = 'CadDriverError';
    this.code = code;
  }
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise(resolve => { setTimeout(resolve, ms); });

function parseTool(value: unknown): ToolSnapshot | null {
  const raw = record(value);
  if (raw === null) return null;
  const key = nonEmptyString(raw['key']);
  if (key === null) return null;
  return {
    key,
    points: finiteNumber(raw['points']) ?? 0,
    ready: raw['ready'] === true,
    openEnded: raw['openEnded'] === true,
    awaitingText: raw['awaiting_text'] === true,
    params: record(raw['params']) ?? {},
  };
}

function parseLog(value: unknown): readonly CommandLogEntry[] {
  return asArray(value)
    .map(item => record(item))
    .filter((item): item is RecordValue => item !== null)
    .map(item => ({
      sequence: finiteNumber(item['sequence']) ?? 0,
      kind: nonEmptyString(item['kind']) ?? '',
      command: nonEmptyString(item['command']),
      code: nonEmptyString(item['code']),
    }));
}

function parseStatus(rawValue: unknown): CadStatusSnapshot {
  const raw = record(rawValue);
  if (raw === null) throw new CadDriverError('cad_status.invalid', 'expected an object');
  const selection = record(raw['selection']);
  const popupRaw = record(raw['popup']);
  const popup = popupRaw === null
    ? null
    : {
      kind: nonEmptyString(popupRaw['kind']) ?? '',
      modal: popupRaw['modal'] === true,
    };
  const progress = raw['make2dProgress'];
  return {
    raw,
    documentLabel: nonEmptyString(raw['documentLabel']),
    entityCount: finiteNumber(raw['entityCount']),
    error: nonEmptyString(raw['error']),
    selectionCount: finiteNumber(selection?.['count']) ?? 0,
    selectionEmpty: selection?.['empty'] !== false,
    tool: parseTool(raw['tool']),
    popup,
    commandLog: parseLog(raw['commandLog']),
    domain: nonEmptyString(raw['applicationDomain']),
    loading: raw['loading'] === true,
    make2dProgress: progress === undefined ? null : progress,
    view: record(raw['view']),
  };
}

function parseOutliner(value: unknown): OutlinerSnapshot {
  const raw = record(value);
  if (raw === null) throw new CadDriverError('outliner.invalid', 'expected an object');
  const rows: OutlinerRow[] = [];
  for (const item of asArray(raw['rows'])) {
    const row = record(item);
    if (row === null) continue;
    const id = finiteNumber(row['id']);
    if (id === null) continue;
    rows.push({
      kind: nonEmptyString(row['kind']) ?? '',
      id,
      label: nonEmptyString(row['label']) ?? '',
      depth: finiteNumber(row['depth']) ?? 0,
      hidden: row['hidden'] === true,
      selectable: row['selectable'] === true,
      selectIds: asArray(row['selectIds'])
        .map(finiteNumber)
        .filter((entry): entry is number => entry !== null),
    });
  }
  return {
    revision: finiteNumber(raw['revision']) ?? 0,
    rows,
    total: finiteNumber(raw['total']) ?? rows.length,
    truncated: raw['truncated'] === true,
  };
}

function ackAccepted(ack: unknown): void {
  const raw = record(ack);
  if (raw?.['accepted'] !== true) {
    throw new CadDriverError('cad.ack_invalid', 'host did not accept the request');
  }
}

function maxSequence(log: readonly CommandLogEntry[]): number {
  let max = 0;
  for (const entry of log) if (entry.sequence > max) max = entry.sequence;
  return max;
}

function normalizeVec3(value: unknown): readonly [number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [x, y, z] = value.map(finiteNumber);
  if (x === null || y === null || z === null) return null;
  return [x, y, z];
}

function parseCameraAnswer(value: unknown): CadCameraView {
  const answer = record(value);
  if (answer === null || answer['ok'] !== true) {
    const error = record(value)?.['error'];
    throw new CadDriverError(
      typeof error === 'string' && error !== '' ? error : 'cad_api.invalid_answer',
    );
  }
  const camera = record(record(answer['value'])?.['camera']);
  if (camera === null) throw new CadDriverError('cad_api.invalid_answer', 'missing camera');
  const eye = normalizeVec3(camera['eye']);
  const target = normalizeVec3(camera['target']);
  const up = normalizeVec3(camera['up']);
  const projection = record(camera['projection']);
  const mode = camera['mode'];
  if (eye === null || target === null || up === null || projection === null
    || (mode !== '2d' && mode !== '3d')) {
    throw new CadDriverError('cad_api.invalid_answer', 'malformed camera');
  }
  if (projection['kind'] === 'orthographic') {
    const scale = finiteNumber(projection['scale']);
    if (scale === null) throw new CadDriverError('cad_api.invalid_answer', 'bad orthographic scale');
    return { eye, target, up, projection: { kind: 'orthographic', scale }, mode };
  }
  if (projection['kind'] === 'perspective') {
    const fov = finiteNumber(projection['verticalFovRadians']);
    if (fov === null) throw new CadDriverError('cad_api.invalid_answer', 'bad perspective fov');
    return { eye, target, up, projection: { kind: 'perspective', verticalFovRadians: fov }, mode };
  }
  throw new CadDriverError('cad_api.invalid_answer', 'unknown projection kind');
}

/** The asynchronous CAD driver used by every agent tool. */
export interface CadDriver {
  status(): Promise<CadStatusSnapshot>;
  outliner(): Promise<OutlinerSnapshot>;
  layers(): Promise<RecordValue>;
  currentSelectionIds(): Promise<readonly number[]>;
  selectEntities(ids: readonly number[]): Promise<CadStatusSnapshot>;
  ensureIdle(): Promise<void>;
  readCamera(): Promise<CadCameraView>;
  setCamera(presetOrCamera: string | CadCameraView): Promise<CadCameraView>;
  standardView(view: string): Promise<void>;
  capture(full?: boolean): Promise<CadCapture>;
  /** Wait for `predicate`, failing on a new command error or timeout. */
  waitFor(
    predicate: (status: CadStatusSnapshot) => boolean,
    label: string,
    options?: { readonly timeoutMs?: number; readonly failSeq?: number },
  ): Promise<CadStatusSnapshot>;
  /** Begin a draw tool; resolves once the tool is active. */
  beginTool(command: string, expectedToolKey: string): Promise<CadStatusSnapshot>;
  /** Feed one exact world point and wait until the capture reports it. */
  capturePoint(point: readonly [number, number, number], expectedPoints: number): Promise<CadStatusSnapshot>;
  /** Set one active-tool numeric parameter and wait until status shows it. */
  setToolParameter(parameter: string, value: number): Promise<CadStatusSnapshot>;
  /** Confirm the active tool and wait for completion (tool cleared + change). */
  confirmTool(
    baseline: { readonly entityCount: number | null; readonly failSeq: number },
    expected?: {
      readonly entityCount?: number;
      readonly requireEntityChange?: boolean;
      readonly timeoutMs?: number;
    },
  ): Promise<CadStatusSnapshot>;
  /** Close the active LINE capture (commits immediately). */
  closeLine(baseline: { readonly entityCount: number | null; readonly failSeq: number }): Promise<CadStatusSnapshot>;
  /** Send terminal text for TEXT/MTEXT and wait for completion. */
  sendToolText(
    text: string,
    baseline: { readonly entityCount: number | null; readonly failSeq: number },
  ): Promise<CadStatusSnapshot>;
  /** Run a direct command and wait for a new command-log entry without error. */
  runCommand(
    command: string,
    options?: { readonly timeoutMs?: number; readonly predicate?: (status: CadStatusSnapshot) => boolean },
  ): Promise<CadStatusSnapshot>;
  /** Ids of selectable rows that did not exist in `before`. */
  newEntityIds(before: OutlinerSnapshot, after?: OutlinerSnapshot): Promise<readonly number[]>;
  /** Latest entity ids (ascending) in the outliner. */
  entityIds(): Promise<readonly number[]>;
  /** Poll a boolean/background job until the operand count collapses or fails. */
  waitForBoolean(
    baseline: { readonly entityCount: number | null; readonly failSeq: number },
    operands: number,
    timeoutMs?: number,
  ): Promise<CadStatusSnapshot>;
  /** Poll MAKE2D until its progress clears and commits. */
  waitForMake2d(
    baseline: { readonly entityCount: number | null; readonly failSeq: number },
    timeoutMs?: number,
  ): Promise<CadStatusSnapshot>;
}

/** Build the driver over one invoke transport. */
export function createCadDriver(options: CadDriverOptions): CadDriver {
  const invoke = options.invoke;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const pollMs = Math.max(1, Math.floor(options.pollMs ?? 25));
  const defaultTimeout = Math.max(50, options.timeoutMs ?? 8000);

  const status = async (): Promise<CadStatusSnapshot> =>
    parseStatus(await invoke('cad_status'));

  const waitFor: CadDriver['waitFor'] = async (predicate, label, waitOptions = {}) => {
    const timeoutMs = waitOptions.timeoutMs ?? defaultTimeout;
    const deadline = now() + timeoutMs;
    let last: CadStatusSnapshot | null = null;
    while (true) {
      const current = await status();
      last = current;
      if (waitOptions.failSeq !== undefined) {
        const failure = current.commandLog.find(
          entry => entry.sequence > waitOptions.failSeq! && entry.kind === 'error',
        );
        if (failure) {
          throw new CadDriverError(
            failure.code ? failure.code : 'command.failed',
            `${failure.command ?? 'command'} failed`,
          );
        }
      }
      if (predicate(current)) return current;
      if (now() >= deadline) {
        throw new CadDriverError(
          'agent.wait_timeout',
          `${label} (tool=${current.tool?.key ?? 'none'}, points=${current.tool?.points ?? 0}, `
          + `entityCount=${String(current.entityCount)}, error=${current.error ?? 'none'})`,
        );
      }
      await sleep(pollMs);
    }
  };

  const ensureIdle = async (): Promise<void> => {
    const current = await status();
    if (current.tool === null) return;
    const failSeq = maxSequence(current.commandLog);
    ackAccepted(await invoke('cad_command', { command: 'CANCEL' }));
    await waitFor(state => state.tool === null, 'cancel active tool', {
      timeoutMs: 3000,
      failSeq,
    });
  };

  const outliner = async (): Promise<OutlinerSnapshot> =>
    parseOutliner(await invoke('cad_outliner'));

  const currentSelectionIds = async (): Promise<readonly number[]> => {
    const deadline = now() + defaultTimeout;
    while (true) {
      const answer = record(await invoke('cad_api_call', {
        namespace: 'EditorInput',
        operation: 'editor.currentSelection',
        parameters: {},
      }));
      if (answer === null) throw new CadDriverError('cad_api.invalid_answer', 'selection');
      if (answer['ok'] === true) {
        const ids = asArray(record(answer['value'])?.['objectIds'])
          .map(value => {
            if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
            const number = Number(value);
            return Number.isSafeInteger(number) ? number : null;
          })
          .filter((id): id is number => id !== null);
        return ids;
      }
      const error = nonEmptyString(answer['error']) ?? 'cad_api.invalid_answer';
      if (error === 'cad_waiting' && now() < deadline) {
        await sleep(pollMs);
        continue;
      }
      throw new CadDriverError(error);
    }
  };

  const selectEntities = async (ids: readonly number[]): Promise<CadStatusSnapshot> => {
    if (ids.length === 0) throw new CadDriverError('selection.empty', 'no entity ids supplied');
    const current = await status();
    if (current.popup?.modal === true) {
      throw new CadDriverError('popup.modal_open', `popup ${current.popup.kind}`);
    }
    const failSeq = maxSequence(current.commandLog);
    ackAccepted(await invoke('cad_select_entities', { entityIds: [...ids] }));
    return waitFor(
      state => state.selectionCount === ids.length && state.tool === null,
      `select ${ids.length} entit${ids.length === 1 ? 'y' : 'ies'}`,
      { failSeq },
    );
  };

  const readCamera = async (): Promise<CadCameraView> => {
    const deadline = now() + defaultTimeout;
    while (true) {
      try {
        return parseCameraAnswer(await invoke('cad_api_call', {
          namespace: 'EditorInput',
          operation: 'editor.camera',
          parameters: {},
        }));
      } catch (error) {
        if (error instanceof CadDriverError && error.code === 'cad_waiting' && now() < deadline) {
          await sleep(pollMs);
          continue;
        }
        throw error;
      }
    }
  };

  const cameraEquals = (left: CadCameraView, right: CadCameraView): boolean => {
    const triple = (a: readonly number[], b: readonly number[]) =>
      a.length === b.length && a.every((value, index) => Math.abs(value - b[index]) < 1e-6);
    if (left.mode !== right.mode || !triple(left.eye, right.eye)
      || !triple(left.target, right.target) || !triple(left.up, right.up)) return false;
    if (left.projection.kind !== right.projection.kind) return false;
    if (left.projection.kind === 'orthographic' && right.projection.kind === 'orthographic') {
      return Math.abs(left.projection.scale - right.projection.scale) < 1e-6;
    }
    if (left.projection.kind === 'perspective' && right.projection.kind === 'perspective') {
      return Math.abs(left.projection.verticalFovRadians - right.projection.verticalFovRadians) < 1e-6;
    }
    return false;
  };

  const tripleEquals = (left: unknown, right: unknown): boolean => {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== 3 || right.length !== 3) return false;
    return left.every((value, index) =>
      typeof value === 'number' && typeof right[index] === 'number'
      && Math.abs(value - (right[index] as number)) < 1e-6);
  };

  const viewEquals = (left: RecordValue | null, right: RecordValue | null): boolean => {
    if (left === null || right === null) return left === right;
    return left['mode'] === right['mode']
      && left['projection'] === right['projection']
      && tripleEquals(left['eye'], right['eye'])
      && tripleEquals(left['target'], right['target'])
      && tripleEquals(left['up'], right['up']);
  };

  /** Wait for a queued view placement: mode match, a visible change, or settle. */
  const waitPlacement = async (
    label: string,
    expectedMode: string,
    baseline: CadStatusSnapshot,
    failSeq: number,
  ): Promise<void> => {
    const start = now();
    const settleMs = 220;
    const deadline = start + defaultTimeout;
    while (true) {
      const current = await status();
      const failure = current.commandLog.find(entry => entry.sequence > failSeq && entry.kind === 'error');
      if (failure) throw new CadDriverError(failure.code ?? 'view.set.failed', label);
      if (current.error && /^view\.set\./.test(current.error)) {
        throw new CadDriverError(current.error);
      }
      if (current.popup?.modal === true) {
        throw new CadDriverError('popup.modal_open', `popup ${current.popup.kind}`);
      }
      if (current.view !== null && current.view['mode'] === expectedMode) {
        if (!viewEquals(current.view, baseline.view) || now() - start >= settleMs) return;
      }
      if (now() >= deadline) throw new CadDriverError('agent.wait_timeout', label);
      await sleep(pollMs);
    }
  };

  const setCamera = async (presetOrCamera: string | CadCameraView): Promise<CadCameraView> => {
    const baseline = await status();
    const failSeq = maxSequence(baseline.commandLog);
    if (baseline.popup?.modal === true) {
      throw new CadDriverError('popup.modal_open', `popup ${baseline.popup.kind}`);
    }
    const args = typeof presetOrCamera === 'string'
      ? { preset: presetOrCamera }
      : { camera: presetOrCamera };
    ackAccepted(await invoke('cad_set_view', args));
    if (typeof presetOrCamera === 'string') {
      const expectedMode = presetOrCamera === 'plan' ? '2d' : '3d';
      await waitPlacement(`view preset ${presetOrCamera}`, expectedMode, baseline, failSeq);
      return readCamera();
    }
    const deadline = now() + defaultTimeout;
    while (true) {
      const current = await status();
      const failure = current.commandLog.find(entry => entry.sequence > failSeq && entry.kind === 'error');
      if (failure) {
        throw new CadDriverError(failure.code ?? 'view.set.failed', failure.command ?? 'cad_set_view');
      }
      if (current.error && /^view\.set\./.test(current.error)) {
        throw new CadDriverError(current.error);
      }
      try {
        const camera = await readCamera();
        if (cameraEquals(camera, presetOrCamera)) return camera;
      } catch {
        // A mirrored camera read can lag a tick; keep polling until timeout.
      }
      if (now() >= deadline) {
        throw new CadDriverError('agent.wait_timeout', 'set camera');
      }
      await sleep(pollMs);
    }
  };

  const standardView = async (view: string): Promise<void> => {
    const baseline = await status();
    if (baseline.popup?.modal === true) {
      throw new CadDriverError('popup.modal_open', `popup ${baseline.popup.kind}`);
    }
    const failSeq = maxSequence(baseline.commandLog);
    ackAccepted(await invoke('cad_standard_view', { view }));
    const expectedMode = view === 'top' ? '2d' : '3d';
    await waitPlacement(`standard view ${view}`, expectedMode, baseline, failSeq);
  };

  const capture = async (full = false): Promise<CadCapture> => {
    const raw = record(await invoke(full ? 'cad_capture_full' : 'cad_capture'));
    if (raw === null) throw new CadDriverError('capture.invalid_answer', 'expected an object');
    const width = finiteNumber(raw['width']);
    const height = finiteNumber(raw['height']);
    const pngBase64 = nonEmptyString(raw['pngBase64']);
    if (width === null || height === null || pngBase64 === null
      || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new CadDriverError('capture.invalid_answer', 'missing dimensions or PNG data');
    }
    return { width, height, pngBase64 };
  };

  const beginTool = async (command: string, expectedToolKey: string): Promise<CadStatusSnapshot> => {
    await ensureIdle();
    const baseline = await status();
    const failSeq = maxSequence(baseline.commandLog);
    ackAccepted(await invoke('cad_command', { command }));
    return waitFor(
      state => state.tool?.key === expectedToolKey && state.tool.points === 0,
      `start ${expectedToolKey}`,
      { failSeq },
    );
  };

  const capturePoint = async (
    point: readonly [number, number, number],
    expectedPoints: number,
  ): Promise<CadStatusSnapshot> => {
    const baseline = await status();
    const failSeq = maxSequence(baseline.commandLog);
    if (baseline.tool === null) throw new CadDriverError('tool.no_active', 'no active capture tool');
    ackAccepted(await invoke('cad_tool_point', {
      x: point[0], y: point[1], z: point[2], relative: false,
    }));
    return waitFor(
      state => state.tool !== null && state.tool.points >= expectedPoints,
      `capture point ${expectedPoints}`,
      { failSeq },
    );
  };

  const setToolParameter = async (parameter: string, value: number): Promise<CadStatusSnapshot> => {
    const baseline = await status();
    const failSeq = maxSequence(baseline.commandLog);
    ackAccepted(await invoke('cad_set_tool_parameter', { parameter, number: value }));
    return waitFor(
      state => state.tool !== null
        && typeof state.tool.params[parameter] === 'number'
        && Math.abs((state.tool.params[parameter] as number) - value) < 1e-9,
      `set ${parameter}=${value}`,
      { failSeq },
    );
  };

  const confirmTool: CadDriver['confirmTool'] = async (baseline, expected = {}) => {
    ackAccepted(await invoke('cad_command', { command: 'CONFIRM' }));
    const expectedCount = expected.entityCount;
    const requireChange = expected.requireEntityChange === true;
    return waitFor(
      state => {
        if (state.tool !== null) return false;
        if (expectedCount !== undefined) return state.entityCount === expectedCount;
        if (!requireChange) return true;
        return baseline.entityCount !== null && state.entityCount !== null
          && state.entityCount !== baseline.entityCount;
      },
      'confirm tool capture',
      { timeoutMs: expected.timeoutMs ?? defaultTimeout, failSeq: baseline.failSeq },
    );
  };

  const closeLine: CadDriver['closeLine'] = async baseline => {
    ackAccepted(await invoke('cad_tool_option', { option: 'close' }));
    return waitFor(
      state => state.tool === null
        && baseline.entityCount !== null && state.entityCount !== null
        && state.entityCount > baseline.entityCount,
      'close LINE capture',
      { failSeq: baseline.failSeq },
    );
  };

  const sendToolText: CadDriver['sendToolText'] = async (text, baseline) => {
    ackAccepted(await invoke('cad_set_tool_text', { text }));
    return waitFor(
      state => state.tool === null
        && baseline.entityCount !== null && state.entityCount !== null
        && state.entityCount > baseline.entityCount,
      'send tool text',
      { failSeq: baseline.failSeq },
    );
  };

  const runCommand: CadDriver['runCommand'] = async (command, runOptions = {}) => {
    const baseline = await status();
    if (baseline.popup?.modal === true) {
      throw new CadDriverError('popup.modal_open', `popup ${baseline.popup.kind}`);
    }
    const failSeq = maxSequence(baseline.commandLog);
    ackAccepted(await invoke('cad_command', { command }));
    return waitFor(
      state => {
        const applied = state.commandLog.some(entry => entry.sequence > failSeq && entry.kind !== 'error');
        const effect = runOptions.predicate ? runOptions.predicate(state) : false;
        return effect || (applied && runOptions.predicate === undefined);
      },
      `command ${command}`,
      { timeoutMs: runOptions.timeoutMs ?? defaultTimeout, failSeq },
    );
  };

  const outlinerIdSet = (snapshot: OutlinerSnapshot): Set<number> => {
    const ids = new Set<number>();
    for (const row of snapshot.rows) {
      if (!row.selectable) continue;
      for (const id of row.selectIds) ids.add(id);
    }
    return ids;
  };

  const newEntityIds: CadDriver['newEntityIds'] = async (before, after) => {
    const current = after ?? await outliner();
    const previous = outlinerIdSet(before);
    const created: number[] = [];
    for (const row of current.rows) {
      if (!row.selectable) continue;
      for (const id of row.selectIds) {
        if (!previous.has(id) && !created.includes(id)) created.push(id);
      }
    }
    return created;
  };

  const entityIds = async (): Promise<readonly number[]> => {
    const current = await outliner();
    const ids: number[] = [];
    for (const row of current.rows) {
      if (!row.selectable) continue;
      for (const id of row.selectIds) if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  };

  const waitForBoolean: CadDriver['waitForBoolean'] = async (baseline, operands, timeoutMs = 30000) => {
    const expected = baseline.entityCount === null ? null : baseline.entityCount - operands + 1;
    const deadline = now() + timeoutMs;
    while (true) {
      const current = await status();
      if (current.error && /solid\.boolean_failed/.test(current.error)) {
        throw new CadDriverError('solid.boolean_failed', current.error);
      }
      const failure = current.commandLog.find(
        entry => entry.sequence > baseline.failSeq && entry.kind === 'error',
      );
      if (failure) throw new CadDriverError(failure.code ?? 'command.failed');
      if (expected !== null && current.entityCount === expected) return current;
      if (now() >= deadline) {
        throw new CadDriverError(
          'agent.wait_timeout',
          `boolean did not settle (entityCount=${String(current.entityCount)}, expected=${String(expected)})`,
        );
      }
      await sleep(pollMs);
    }
  };

  const waitForMake2d: CadDriver['waitForMake2d'] = async (baseline, timeoutMs = 60000) => {
    const deadline = now() + timeoutMs;
    let sawProgress = false;
    while (true) {
      const current = await status();
      const failure = current.commandLog.find(
        entry => entry.sequence > baseline.failSeq && entry.kind === 'error',
      );
      if (failure) throw new CadDriverError(failure.code ?? 'command.failed');
      if (current.error && /^make2d\.failed\b/.test(current.error)) {
        throw new CadDriverError('make2d.failed', current.error);
      }
      if (current.make2dProgress !== null) sawProgress = true;
      const terminalNotice = current.error !== null && /^make2d\.(done|done_insert_skipped|stale|cancelled)\b/.test(current.error);
      if (terminalNotice) {
        if (/^make2d\.(stale|cancelled)\b/.test(current.error!)) {
          throw new CadDriverError(current.error!);
        }
        return current;
      }
      const entityChanged = baseline.entityCount !== null && current.entityCount !== null
        && current.entityCount !== baseline.entityCount;
      if (current.make2dProgress === null && (sawProgress || entityChanged)) return current;
      if (now() >= deadline) throw new CadDriverError('agent.wait_timeout', 'MAKE2D');
      await sleep(pollMs);
    }
  };

  return {
    status,
    outliner,
    layers: async () => {
      const raw = record(await invoke('cad_layers'));
      if (raw === null) throw new CadDriverError('layers.invalid_answer', 'expected an object');
      return raw;
    },
    currentSelectionIds,
    selectEntities,
    ensureIdle,
    readCamera,
    setCamera,
    standardView,
    capture,
    waitFor,
    beginTool,
    capturePoint,
    setToolParameter,
    confirmTool,
    closeLine,
    sendToolText,
    runCommand,
    newEntityIds,
    entityIds,
    waitForBoolean,
    waitForMake2d,
  };
}
