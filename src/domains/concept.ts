// The concept-modeling application-domain profile exposed to the agent.
//
// The concept domain builds massing from closed 2D profiles extruded into exact
// bodies (EXTRUDE), combines them with background booleans, and uses standard
// views + screenshots as its visual feedback loop.

import type { AgentDomainDefinition, AgentSkill, AgentToolPack } from '../types.ts';
import { DRAWING_TOOLS } from './primitives.ts';
import { EDIT_TOOLS, LAYER_TOOLS } from './edit-tools.ts';
import { CONCEPT_MASSING_TOOLS, CONCEPT_PRESENTATION_TOOLS } from './concept-tools.ts';

const SKETCH_PACK: AgentToolPack = Object.freeze({
  id: 'sketch',
  title: 'Profiles and sketch geometry',
  summary:
    'Create closed profiles and helper geometry: rectangles, circles, lines, arcs, text and '
    + 'dimensions. Closed profiles can then be extruded.',
  instructions:
    'A closed profile for EXTRUDE is a closed rectangle/polygon/circle or a closed LINE chain. '
    + 'PLINE created by draw_polyline is open and cannot be extruded.',
  tools: DRAWING_TOOLS,
});

const MASSING_PACK: AgentToolPack = Object.freeze({
  id: 'massing',
  title: 'Massing and exact solids',
  summary:
    'Create extruded box masses from rectangles, extrude existing closed profiles, combine '
    + 'exact solids with union/subtract/intersect, and create PYRAMID primitives.',
  instructions:
    'Solid tools operate on exact model-space bodies. Booleans need operands on the same layer; '
    + 'SUBTRACT uses the first id as the minuend. Prefer `create_box_mass` for simple rectangular '
    + 'masses; use `extrude_profile` for custom profiles.',
  tools: CONCEPT_MASSING_TOOLS,
});

const PRESENTATION_PACK: AgentToolPack = Object.freeze({
  id: 'presentation',
  title: 'Projection, materials and scenes',
  summary:
    'MAKE2D flat projection, PAINT materials, material listing and named scenes saved/restored '
    + 'through the SCENE command.',
  instructions:
    'Materials resolve from the document table then the built-in palette (Red, Blue, Glass, '
    + 'Wood, ...). MAKE2D runs as a background job and waits for completion.',
  tools: CONCEPT_PRESENTATION_TOOLS,
});

const EDIT_PACK: AgentToolPack = Object.freeze({
  id: 'edit',
  title: 'Edit and select entities',
  summary:
    'List entity ids, select, erase, move, copy, rotate, scale, undo/redo. Useful for adjusting '
    + 'profiles and bodies after visual inspection.',
  instructions:
    'Entity ids come from list_entities. Transform tools select their ids before starting the '
    + 'host capture. Use undo/erase to remove trial geometry instead of leaving duplicates.',
  tools: EDIT_TOOLS,
});

const LAYER_PACK: AgentToolPack = Object.freeze({
  id: 'layers',
  title: 'Layers',
  summary: 'Read layers, create a layer, set the active layer, and toggle layer visibility.',
  instructions:
    'A boolean requires every operand on the same layer. Use one layer per massing group or '
    + 'building part when you plan to union/subtract those bodies.',
  tools: LAYER_TOOLS,
});

const MASSING_SKILL: AgentSkill = Object.freeze({
  name: 'concept-massing-from-views',
  title: 'Model building massing from reference views',
  summary:
    'How to translate a plan/elevation/three-view reference into box masses, check proportions '
    + 'from standard views, and refine with booleans.',
  body: [
    '# Concept massing from reference views',
    '',
    '1. **Study the reference.** Note the plan outline, the number of volumes, relative heights',
    '   and any roof/stepped forms. Pick a scale and a ground origin `[0, 0]` so the building sits',
    '   on z=0. Let +Z be up.',
    '2. **Inspect the scene.** Call `inspect_scene`; load `massing` (and `sketch`, `edit`). If',
    '   there is old trial geometry, erase it by id or `undo` before starting.',
    '3. **Plan the camera loop.** Use `standard_view` with `top` for the plan, `front`/`right`',
    '   for elevations, and `isometric` (or `set_camera` preset `overview`) for a 3D check. Call',
    '   `capture_view` after each major change.',
    '4. **Build primary masses.** Use `create_box_mass` with origin `[x, y]`, width and depth',
    '   along X/Y, and height along +Z. For a building with a plinth, tower and wing, create one',
    '   box per volume. Use exact shared coordinates where volumes meet.',
    '5. **Check proportions visually.** Capture the plan and elevations (or isometric) and compare',
    '   silhouettes/heights to the reference. Correct errors with undo, erase, or by redrawing the',
    '   affected mass; do not leave duplicate masses behind.',
    '6. **Refine forms.** For custom footprints, draw a closed profile (`draw_rectangle`,',
    '   `draw_circle`, or `draw_line` with `closed: true`) and call `extrude_profile` with its',
    '   id. Use `create_pyramid` for simple pyramidal roofs.',
    '7. **Combine when useful.** Put operands on the same active layer, then call',
    '   `boolean_bodies` with `operation: "union"` or `"subtract"` and the ordered body ids.',
    '8. **Finish.** Capture a final view, summarise the masses and dimensions you built, and state',
    '   any simplifications (e.g. no windows/interiors, roof simplified to a mass).',
  ].join('\n'),
});

const PRESENTATION_SKILL: AgentSkill = Object.freeze({
  name: 'concept-materials-and-views',
  title: 'Present a concept model with materials and standard views',
  summary:
    'Paint materials by entity id, use MAKE2D for a flat drawing, and save/restore named scenes.',
  body: [
    '# Concept presentation',
    '',
    '- Use `list_entities` to find body ids, then `paint_entities` with a material such as',
    '  `Glass`, `Red`, `Wood` or a document material. Use `list_materials` to see stored rows.',
    '- `make_2d` projects the 3D model to flat geometry on MAKE2D layers; choose a direction and',
    '  visible/hidden/both line sets. It waits for the background job before returning.',
    '- `scene` with `action: "save"` stores the current camera/display state under a name;',
    '  `restore` returns to it and `list` shows stored scenes.',
    '- After presentation changes, call `capture_view` to verify the visual result.',
  ].join('\n'),
});

export const CONCEPT_DOMAIN: AgentDomainDefinition = Object.freeze({
  id: 'concept',
  title: 'Concept modeling',
  labelKey: 'domain.name.concept',
  instructions: [
    'You are an AI concept-modeling agent working in the application concept domain (`concept`).',
    'Write JavaScript for `run_js_script` and build simplified 3D massing and forms from exact',
    'profiles and extrusions through the `cad` script API (draw*, createBoxMass, extrudeProfile,',
    'booleanBodies, createPyramid, paintEntities, make2d, scene, layer/edit methods). Use the',
    'camera tools and `capture_view` screenshots continuously to compare your model against the',
    'user\'s reference. Use `sql_query` for SQL access. Keep the model clean: remove or undo',
    'trial geometry and do not claim completion without a visual check.',
  ].join(' '),
  packs: Object.freeze([SKETCH_PACK, MASSING_PACK, PRESENTATION_PACK, EDIT_PACK, LAYER_PACK]),
  skills: Object.freeze([MASSING_SKILL, PRESENTATION_SKILL]),
});
