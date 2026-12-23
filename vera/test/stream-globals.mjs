// What dxbi.plugin.js's findStream needs around it in a vm harness: the picker as the plugin builds it, over the
// modules in vera/ and the plugin's own describeStream.
import vm from "node:vm";
import { createStreamPicker, veraDesiredLangs } from "../picker/core.js";
import { createStreamPipeline } from "../picker/index.js";
import { veraStreamMatchesVideo } from "../picker/normalize.js";
import { readBuiltPlugin, sliceBetween } from "./repo.mjs";

const SETTINGS = { quickPlayQuality: "0", quickPlayFallback: "best", veraMaxRate: "0", veraAdaptiveRate: false, veraTargetRes: "0", veraStreamPrefer: "", veraStreamHide: "" };

export function findStreamDeps({ streamHints, settings = {} } = {}) {
  const now = { ...SETTINGS, ...settings };
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const { describeStream } = vm.runInNewContext(`${sliceBetween(readBuiltPlugin(), "  const FLAG_LANG = {", "  const streamTools = {")}\n({ describeStream })`, {
    settings: now, window: {}, localStorage: storage, store: { get: () => ({}), set() {} }, viewers: { key: (k) => k, current: () => ({ id: "v" }) }, log() {},
  });
  const picker = createStreamPicker({ settings: now, storage, win: {} });
  return {
    settings: now, IN_TV: false, veraDesiredLangs, veraStreamMatchesVideo,
    veraPick: picker.veraPick, veraStreamRules: picker.veraStreamRules,
    veraStreamPicker: createStreamPipeline({ picker, describeStream, streamHints, aliasAdapter: {}, aiVerdictAdapter: {} }),
  };
}
