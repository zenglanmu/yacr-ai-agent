// The 2D drafting application-domain profile exposed to the agent.
//
// Packs are disclosed progressively: the model receives only the core view
// tools plus the disclosure tools at first, then loads these packs as needed.

import type { AgentDomainDefinition, AgentSkill, AgentToolPack } from '../types.ts';
import { DRAWING_TOOLS } from './primitives.ts';
import { EDIT_TOOLS, LAYER_TOOLS } from './edit-tools.ts';

const DRAW_PACK: AgentToolPack = Object.freeze({
  id: 'draw',
  title: 'Draw 2D geometry',
  summary:
    'Capture-driven primitives: line/polyline chains, rectangles, circles, arcs, single-line '
    + 'text and linear dimensions. Every tool returns the new entity ids.',
  instructions:
    'Drawing tools create geometry through the host capture tools. Coordinates are exact world '
    + 'points [x, y] in drawing units. Newly created entities are not auto-selected: use the '
    + 'returned createdIds with list_entities/select_entities or the editing tools.',
  tools: DRAWING_TOOLS,
});

const EDIT_PACK: AgentToolPack = Object.freeze({
  id: 'edit',
  title: 'Edit and select 2D geometry',
  summary:
    'List entities, select by id, erase, move, copy, rotate, scale, undo and redo. All edits '
    + 'operate on real top-level entity ids from cad_outliner.',
  instructions:
    'Entity ids come from list_entities (top-level model-space rows). Edit tools select their '
    + 'ids before starting a capture tool, so changing selection mid-capture is never needed. '
    + 'Prefer undo over manual erase when correcting the immediately previous action.',
  tools: EDIT_TOOLS,
});

const LAYER_PACK: AgentToolPack = Object.freeze({
  id: 'layers',
  title: 'Layers',
  summary: 'Read the layer table, create layers, set the active layer, and show/hide layers.',
  instructions:
    'Set the active layer before drawing when a drawing should be organised into layers; new '
    + 'entities go onto the active layer.',
  tools: LAYER_TOOLS,
});

const DRAWING_SKILL: AgentSkill = Object.freeze({
  name: 'cad2d-drawing',
  title: 'Replicate a 2D drawing from a reference image',
  summary:
    'How to turn a reference plan/drawing image into accurate 2D geometry: read proportions, '
    + 'plan coordinates, draw, dimension, capture and iterate.',
  body: [
    '# Replicating a 2D drawing',
    '',
    '1. **Look first.** Read the attached image carefully. Identify the overall extents, the main',
    '   outline, openings, internal divisions, text labels and dimensions. Estimate a sensible',
    '   origin (usually the lower-left of the overall outline) and a scale in drawing units.',
    '2. **Set up a clean view.** Load the `draw` and `edit` packs. Use `standard_view` with',
    '   `top` and `inspect_scene` to see the current document. If a previous attempt exists, use',
    '   `list_entities` and `erase_entities` or `undo` before redrawing.',
    '3. **Draw the main outline first.** Use `draw_line` with `closed: true` for an irregular',
    '   closed outline, `draw_rectangle` for rectangular outlines, or `draw_circle`/`draw_arc`',
    '   for curved parts. Rectangular geometry is more precise than freehand approximations.',
    '4. **Add internal features.** Draw walls/partitions/edges as separate lines or polylines.',
    '   Keep coordinates consistent: every shared corner must use the exact same [x, y] point.',
    '5. **Annotate as needed.** Add labels with `draw_text` and explicit sizes with',
    '   `draw_linear_dimension`. Do not invent dimensions that are not in the reference unless',
    '   the user asked you to scale it.',
    '6. **Check visually.** Call `capture_view` and compare the screenshot with the reference',
    '   image. If the drawing is off, fix specific entities (erase/move/redraw) or `undo`; do not',
    '   pile up duplicate geometry.',
    '7. **Finish with a short report.** State what was created, the coordinate assumptions, and',
    '   any parts that remain approximate or unverified.',
  ].join('\n'),
});

const EDITING_SKILL: AgentSkill = Object.freeze({
  name: 'cad2d-editing',
  title: 'Select, transform and clean up 2D geometry',
  summary:
    'Entity-id workflow for list_entities/select_entities, erase, move, copy, rotate, scale, '
    + 'layers and undo/redo.',
  body: [
    '# Editing 2D geometry safely',
    '',
    '- Call `list_entities` to get numeric ids; labels are informational. Use `inspect_scene` if',
    '  you also need layers and the current selection.',
    '- `erase_entities` selects the ids and runs ERASE in one undo step. Only top-level entities',
    '  are addressable; block members are not.',
    '- `move_entities` uses `from` and `to` points; the delta is `to - from`.',
    '- `copy_entities` uses the same delta and returns the new copy ids.',
    '- `rotate_entities` rotates counter-clockwise by `angleDegrees` about `base`.',
    '- `scale_entities` scales uniformly about `base`; `factor` must be positive.',
    '- Use `undo` to revert the most recent transaction and `redo` to reapply it.',
    '- Organise with `create_layer`, `set_active_layer`, `list_layers` and `set_layer_visible`.',
    '- After editing, call `capture_view` to confirm the result visually.',
  ].join('\n'),
});

export const CAD2D_DOMAIN: AgentDomainDefinition = Object.freeze({
  id: 'cad2d',
  title: '2D CAD drafting',
  labelKey: 'domain.name.cad2d',
  instructions: [
    'You are an AI drafting agent working in the application 2D CAD domain (`cad2d`).',
    'Write JavaScript for `run_js_script` and drive 2D geometry through the `cad` script API',
    '(draw*, edit*, layer methods, inspectScene/status/outliner/command) using exact world',
    'points `[x, y]` in drawing units; y increases upward. Prefer exact primitives over',
    'approximating curves with many lines. After meaningful edits, call `capture_view` and',
    'iterate on concrete visual differences. Use `sql_query` for SQL access. Report real',
    'refusals or unsupported operations honestly; never claim a drawing is finished without',
    'checking it.',
  ].join(' '),
  packs: Object.freeze([DRAW_PACK, EDIT_PACK, LAYER_PACK]),
  skills: Object.freeze([DRAWING_SKILL, EDITING_SKILL]),
});
