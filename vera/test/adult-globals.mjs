// P0-A adult safety helpers for vm harnesses that slice single methods out of dxbi.plugin.js: the plugin's own
// synced copies (vera/core/adult-safety.js + the stream-level helpers in vera/picker/normalize.js), as ES modules.
// The 18+ opt-in reads globalThis.veraSearch (absent here: off), so a harness runs as a viewer with 18+ off.
import * as safety from "../core/adult-safety.js";
import * as normalize from "../picker/normalize.js";
import { veraStreamRules } from "../picker/core.js";

const SAFETY = [
  "VERA_ADULT_DENIED_MESSAGE", "VERA_ADULT_UNAVAILABLE_MESSAGE", "VERA_ADULT_VERIFY_MESSAGE",
  "veraAdultDenial", "veraAdultFound", "veraAdultOptIn", "veraAdultPass", "veraAdultPassHolds", "veraAdultStored", "veraAdultTitleClass", "veraAdultTitleMarked", "veraAdultVerdict",
];
const NORMALIZE = [
  "veraAdultStreamText", "veraAdultTitleLookup", "veraItemAdultVerdict", "veraPlayerLinkRoute", "veraPlayerLinkStream",
  "veraNamedPool", "veraPlayerLinkVerdict", "veraReadyMeta", "veraStreamAdultMarked", "veraStreamAdultVerdict", "veraStreamMatchesVideo", "veraStreamRowCheck",
];
// (by name, so a checkout without one of them still loads: its harness then fails on the missing call, not on import)
export const adultGlobals = Object.fromEntries([
  ["veraStreamRules", veraStreamRules],
  ...SAFETY.filter((k) => k in safety).map((k) => [k, safety[k]]),
  ...NORMALIZE.filter((k) => k in normalize).map((k) => [k, normalize[k]]),
]);

// A Ready title page for a fixture state (a named title: clean unless its details say otherwise)
export const readyMeta = (content) => ({ content: { type: "Ready", content: { name: "Show", ...content } } });

// A vm context for a sliced plugin method: the adult helpers, with a title lookup that finds a clean, named title
// (as Cinemeta answers for an ordinary title); extra wins
export const adultCtx = (extra = {}) => ({
  ...adultGlobals,
  veraAdultTitleLookup: async (type, id) => (id ? { id, type, name: "Title" } : null),
  ...extra,
});
