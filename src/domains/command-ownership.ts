// Domain ownership of host commands, mirrored for the plugin bundle.
//
// The host's `apps/desktop-ui/src/commands/command-domains.ts` is the live
// admission table; the plugin is a separately built ES module and cannot import
// host source. This mirror is pinned by `agent-plugin.test.ts` in the desktop UI
// suite, so a change on either side fails the contract test instead of silently
// exposing a cross-domain command to the model.

export type AgentOwnedDomain = 'bim' | 'concept' | 'mechanical';

const set = (names: readonly string[]): ReadonlySet<string> => new Set(names);

const BIM_COMMANDS = set([
  'WALL', 'DOOR', 'WINDOW', 'FLOOR', 'ROOF', 'ROOM',
  'LEVEL', 'LEVELEDIT', 'GRIDLINE', 'ELEVATION',
  'BEAM', 'BRACE', 'COLUMN', 'DATUMPLANE',
  'CEILING', 'STAIR', 'RAMP', 'FOOTING',
  'DUCT', 'CABLETRAY', 'PIPE', 'CONDUIT', 'BIMAREA', 'BIMSPACE',
  // Round-1 BIM elements: railing/truss, foundations, rebar, equipment,
  // fittings, tag and symbol.
  'RAILING', 'TRUSS', 'WALLFOUNDATION', 'PILEFOUNDATION', 'REBAR', 'REBARSET',
  'MECHANICALEQUIPMENT', 'PLUMBINGFIXTURE', 'ELECTRICALEQUIPMENT', 'LIGHTINGFIXTURE',
  'DUCTFITTING', 'PIPEFITTING', 'TAG', 'SYMBOL',
  // Round-2 BIM elements: callout, duplicate view, toposurface, building pad,
  // zones, in-place mass, material tag and color-fill legend.
  'CALLOUT', 'DUPLICATEVIEW', 'TOPOSURFACE', 'BUILDINGPAD', 'BIMZONE',
  'HVACZONE', 'MASSINSITU', 'MATERIALTAG', 'COLORFILLLEGEND',
  // Round-3 BIM elements: steel plate, bolts, weld bead and the read-only
  // system browser/check reports.
  'PLATE', 'BOLTS', 'WELDS', 'CHECKSYSTEMS', 'SYSTEMBROWSER', 'MATERIALTAKEOFF',
  // Round-5 BIM elements: precast concrete and the site surface split.
  'PRECASTELEMENT', 'PRECASTREBAR', 'PRECASTCONNECTION', 'PRECASTSEGMENT', 'SITESPLIT',
  // Round-6 BIM elements: cover settings, face-based elements and work plane.
  'COVER', 'WALLBYFACE', 'ROOFBYFACE', 'WORKPLANESET', 'WORKPLANESHOW',
  // Round-7 BIM elements: phasing, curtain-by-face, steel modifiers, family load.
  'PHASING', 'CURTAINBYFACE', 'SHORTEN', 'MITER', 'LOADFAMILY', 'LOADFAMILYTYPE',
  // Round-8 BIM elements: steel connections/modifiers, copy-monitor and color scheme.
  'COLORSCHEME', 'CONNECTION', 'MODIFYCONNECTION', 'STRUCTURALCONNECTION', 'STEELAUTOMATION',
  'CORNERCUT', 'COPE', 'COPYMONITOR', 'COORDINATIONREVIEW',
  // Round-9 BIM elements: link models and worksharing.
  'LINKIFC', 'LINKIFCMODEL', 'LINKREVIT', 'LINKREVITMODEL', 'WORKSETS', 'SYNC', 'RELOADLATEST',
  // Round-10 BIM elements: profile/free openings and family type editing.
  'OPENINGPROFILE', 'OPENINGFREE', 'FAMILYTYPEEDIT',
  // Round-23 BIM command: family type rename/delete.
  'FAMILYTYPE',
  // Round-25 BIM command: project information.
  'PROJECTINFO',
  // Round-26 BIM command: assembly creation.
  'ASSEMBLY',
  // Round-27 BIM commands: assembly delete and list.
  'ASSEMBLYDELETE', 'ASSEMBLYLIST',
  // Round-28 BIM command: assembly rename.
  'ASSEMBLYRENAME',
  // Round-31 BIM command: vertical mullion creation.
  'MULLION',
  // Round-36 BIM command: horizontal mullion.
  'MULLIONH',
  // Round-45 BIM command: curtain grid mullions.
  'CURTAINGRID',
  // Round-52 BIM command: create an assembly view.
  'ASSEMBLYVIEW',
  // Round-11 BIM elements: slab profile openings, independent schedule and legend objects.
  'OPENINGPROFILESLAB', 'SCHEDULE', 'LEGEND',
  // Round-12 BIM element: family geometry load.
  'LOADFAMILYGEOM',
  // Round-13 BIM element: view templates.
  'VIEWTEMPLATE',
  // Round-14 BIM elements: design options, datum points and scope box.
  'DESIGNOPTIONS', 'PROJECTBASEPOINT', 'SURVEYPOINT', 'SCOPEBOX',
  // Round-15 BIM elements: view filters, boundary lines and keynotes.
  'VIEWFILTER', 'ROOMSEPARATOR', 'AREABOUNDARY', 'PROPERTYLINE', 'KEYNOTE',
  // Round-16 BIM elements: global parameters, section box, scope crop and room tag.
  'GLOBALPARAM', 'SECTIONBOX', 'SCOPECROP', 'ROOMTAG',
  // Round-17 BIM elements: keynote with leader and spot elevation.
  'KEYNOTELEADER', 'SPOTELEVATION',
  // Round-18 BIM elements: keynote library, set type and spot coordinate.
  'KEYNOTEKEY', 'SETTYPE', 'SPOTCOORDINATE',
  // Round-20 BIM elements: area tag and space tag.
  'AREATAG', 'SPACETAG',
  // Round-21 BIM element: schedule refresh.
  'SCHEDULEREFRESH',
  // Round-22 BIM element: legend refresh.
  'LEGENDREFRESH',
  'VIEWRANGE', 'WALK', 'BIMEXPORT', 'OPENING', 'BIMTABLE',
]);

const CONCEPT_COMMANDS = set([
  'FOLLOWME', 'OUTERSHELL', 'TRIMSOLID', 'SPLITSOLID',
  'SOFTENEDGES', 'SHADOWS', 'FOG', 'SCENE', 'TEXT3D',
  'FLIP', 'GUIDE', 'WALK', 'LOOKAROUND', 'MATCHPHOTO', 'OVERLAYS',
  'MAKE2D', 'PIE', 'PROTRACTOR', 'ARC2POINT', 'REPLACECOMPONENT',
  'CAMERA TWO-POINT', 'CAMERA WALK', 'DIST GUIDE', 'PROTRACTOR GUIDE',
]);

const MECHANICAL_COMMANDS = set([
  'INSERTCOMPONENT', 'REPLACECOMPONENT', 'MATE', 'DELMATE', 'MATEFLIP', 'EXPLODEASSEMBLY',
  'DATUMPLANE', 'DATUMAXIS',
  'SCENE',
  'SHADOWS', 'FOG',
  'EXTRUDECUT', 'SHELLBOX', 'DRAFTCHECK', 'INTERFERENCECHECK', 'SECTIONPROPS',
  'SLOT',
  'COMPONENTPATTERN', 'HOLE',
  'MAKEDRAWING',
  'DRAWMODELITEMS', 'DRAWSMARTDIM', 'DRAWBOM',
  'DRAWVIEW', 'SECTIONVIEW', 'DETAILVIEW', 'DRAWNOTE',
  'BALLOON', 'BALLOONSTACK', 'DATUMFEATURE', 'GEOMTOL', 'SURFACEFINISH', 'HOLECALLOUT',
  'BOMSET', 'BOMDELETE', 'BOMTEMPLATE', 'BOMCOLUMN', 'BOMROLLUP', 'BOMDERIVED',
  'REVISION', 'REVISIONTABLE',
  'CONSTRUCTION',
  'SKETCHFILLET',
  'SKETCHCHAMFER',
  'MIRRORCOMPONENT',
  'BOMTEMPLATESAVE', 'BOMTEMPLATEAPPLY', 'BOMTEMPLATEDELETE',
  'FEATUREEDIT', 'FEATURESUPPRESS', 'FEATUREUNSUPPRESS',
  'FEATUREDELETE', 'FEATUREREORDER',
  'WELDCUTLIST', 'SHEETLIST', 'MATLIST', 'BOMEXPORT', 'WELDCUTLISTEXPORT', 'DESIGNTABLEEXPORT', 'DESIGNTABLEIMPORT',
  'ROLLBACK', 'ROLLFORWARD',
  'STRUCTURALMEMBER', 'ENDCAP', 'GUSSET', 'WELDBEAD', 'WELDPROFILE',
  'ENDTRIM', 'WELDSYMBOL',
  // Drawing-BOM row edits and feature family commands owned by mechanical.
  'BOMINSERT', 'BOMCOPY', 'BOMMOVEUP', 'BOMMOVEDOWN', 'BOMSORT', 'BOMCLEAR', 'BOMRENUMBER',
  'THICKEN',
  'MATLISTEXPORT', 'SHEETLISTEXPORT', 'REVISIONTABLEEXPORT',
]);

/** The three domain-owned sets, exported for the cross-package drift test. */
export const AGENT_DOMAIN_COMMANDS: Readonly<Record<AgentOwnedDomain, ReadonlySet<string>>> =
  Object.freeze({
    bim: BIM_COMMANDS,
    concept: CONCEPT_COMMANDS,
    mechanical: MECHANICAL_COMMANDS,
  });

const OWNED_DOMAINS: readonly AgentOwnedDomain[] = Object.freeze([
  'bim', 'concept', 'mechanical',
]);

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}

export type CommandAliasMap = ReadonlyMap<string, string>;

function canonicalKeys(
  id: unknown,
  aliases?: CommandAliasMap,
): { readonly exact: string; readonly base: string } | null {
  if (typeof id !== 'string') return null;
  const normalized = normalize(id);
  if (normalized === '') return null;
  const target = normalize(aliases?.get(normalized) ?? normalized);
  const parts = target.split(' ');
  return { exact: target, base: parts[0] };
}

export function commandOwnerDomains(
  id: unknown,
  aliases?: CommandAliasMap,
): readonly AgentOwnedDomain[] {
  const keys = canonicalKeys(id, aliases);
  if (keys === null) return [];
  const owners: AgentOwnedDomain[] = [];
  for (const domain of OWNED_DOMAINS) {
    const commands = AGENT_DOMAIN_COMMANDS[domain];
    if (commands.has(keys.exact) || commands.has(keys.base)) owners.push(domain);
  }
  return owners;
}

export function commandAllowedInDomain(
  id: unknown,
  domain: string | null | undefined,
  aliases?: CommandAliasMap,
): boolean {
  if (!domain) return true;
  const owners = commandOwnerDomains(id, aliases);
  return owners.length === 0 || owners.includes(domain as AgentOwnedDomain);
}
