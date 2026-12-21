// Vera: the veraAi facade. One object with every method the old vera/ai.js had, so dxbi.plugin.js, the
// stream picker and the tests keep calling veraAi.* as before. Behind it:
//   vera/ai/openrouter.js   the OpenRouter client (keys, lanes, breakers, model choice, retry, HTTP)
//   vera/ai/for-you.js      For you reranking            vera/ai/more-like.js   More Like This reranking
//   vera/ai/billboard.js    Billboard curation + posters  vera/ai/moods.js       Mood ranking + custom Moods
//   vera/picker/stream-check.js  the stream picker's AI verdicts (created on first use)
// The facade inherits the client's members, so a test or feature that replaces veraAi.enabled / isDecisionModel /
// key is seen by every feature (they all hold the facade as their client). Feature members are published as
// forwarders: replacing veraAi.curateBillboard changes what callers of veraAi get, not the feature's own calls.
import { aiStem, aiCalibrateDecisions, aiAnchoredCalibrate, aiFormatTasteLines } from "./scoring.js";
import { createOpenRouterClient } from "./openrouter.js";
import { createForYouAi } from "./for-you.js";
import { createMoreLikeAi } from "./more-like.js";
import { createBillboardAi } from "./billboard.js";
import { createMoodAi } from "./moods.js";
import { createStreamCheck } from "../picker/stream-check.js";

const AI_STREAM_CHECK_VALUES = [
  "STREAM_CHECK_STORE", "STREAM_CHECK_VERSION", "STREAM_CHECK_TTL", "STREAM_CHECK_MAX", "STREAM_CHECK_PARSER_V",
  "STREAM_CHECK_BATCH_MAX", "STREAM_CHECK_OTHERS_MAX", "STREAM_CHECK_FRAG_MAX", "STREAM_CHECK_FAIL_TTL",
  "STREAM_CHECK_FAIL_MAX", "STREAM_CHECK_DEADLINE_MS", "STREAM_CHECK_FILM_CRITERIA", "STREAM_CHECK_CRED_LABEL",
  "streamCheckMem", "streamCheckPending", "streamCheckFailed", "streamCheckAborts",
];
const AI_STREAM_CHECK_STATE = ["streamCheckHydrated", "streamCheckGen", "streamCheckConsented"];
const AI_STREAM_CHECK_METHODS = [
  "streamCheckFilmLines", "streamCheckEnabled", "streamCheckSettingsReady", "streamCheckAccount", "streamCheckKids",
  "streamCheckViewer", "streamCheckOrigin", "streamCheckSameOrigin", "streamCheckNorm", "streamCheckSafeText",
  "streamCheckPercentDecode", "streamCheckCredLabelled", "streamCheckUnsafe", "streamCheckTokenLike",
  "streamCheckFragment", "streamCheckFragText", "streamCheckTitles", "streamCheckPromptLists", "streamCheckAliasSig",
  "streamCheckKey", "streamCheckFilmFragment", "streamCheckFilmKey", "streamCheckFilmContext", "cachedFilmVerdict",
  "streamCheckContext", "streamCheckHydrate", "cachedStreamVerdict", "streamCheckLookup", "trimStreamChecks",
  "clearStreamChecks", "abortStreamChecks", "streamCheckBackoff", "streamCheckBackedOff", "streamCheckSave",
  "streamCheckFromScore", "streamCheckFromFilmScore", "streamCheckFromFilmChat", "streamCheckFromChat",
  "streamCheckWhyOff", "streamCheckTrace", "warmStreamChecks", "streamCheckGroup", "streamCheckRun",
];

// Publish a feature's members on the facade: methods as forwarders, values as live accessors.
function publishAiFeature(target, feature, names = Object.keys(feature)) {
  const read = typeof feature === "function" ? feature : () => feature;
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(target, name)) throw new Error(`veraAi: ${name} published twice`);
    const probe = typeof feature === "function" ? null : feature[name];
    if (typeof probe === "function" || (typeof feature === "function" && AI_STREAM_CHECK_METHODS.includes(name))) {
      target[name] = (...args) => read()[name](...args);
    } else {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: true,
        get: () => read()[name],
        set: (v) => { read()[name] = v; },
      });
    }
  }
}

export function createVeraAi(deps = {}) {
  const client = deps.client || createOpenRouterClient(deps);
  const ai = Object.create(client);
  // The shared scoring helpers stay callable as veraAi.stem / calibrateDecisions / formatTasteLines.
  ai.stem = aiStem;
  ai.calibrateDecisions = aiCalibrateDecisions;
  ai.anchoredCalibrate = aiAnchoredCalibrate;
  ai.formatTasteLines = aiFormatTasteLines;
  publishAiFeature(ai, createForYouAi({ client: ai }));
  publishAiFeature(ai, createMoreLikeAi({ client: ai }));
  publishAiFeature(ai, createBillboardAi({ client: ai, fetch: deps.fetch }));
  publishAiFeature(ai, createMoodAi({ client: ai }));
  // The stream checker is made on first use, as before: it reads settings and storage when created.
  let streamCheck = null;
  ai._streamCheck = () => {
    if (!streamCheck) {
      const make = typeof deps.createStreamCheck === "function"
        ? deps.createStreamCheck
        : typeof createStreamCheck === "function" ? createStreamCheck : null;
      if (!make) throw new Error("vera/picker/stream-check.js not loaded");
      streamCheck = make({ aiClient: ai });
    }
    return streamCheck;
  };
  publishAiFeature(ai, ai._streamCheck, [...AI_STREAM_CHECK_VALUES, ...AI_STREAM_CHECK_STATE, ...AI_STREAM_CHECK_METHODS]);
  return ai;
}

export const veraAi = createVeraAi();
if (typeof window !== "undefined") window.__veraAiDebug = () => veraAi.debug();
