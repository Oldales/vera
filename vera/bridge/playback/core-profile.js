// Which Stremio profile the core has selected, known without waiting: asked right before a playback's place or "watched"
// is written. The core changes profile first and Vera's own viewer follows a moment later; in between, a write would land
// in the next profile (PlaybackProgressSpec.lean, mayWrite).

const PROFILE_READ_MS = 750;

export function createCoreProfile({ core, onCoreEvent } = {}) {
  let id = "";
  let announced = "";
  let gen = 0;
  let listening = false;
  let reading = null;
  let until = 0;

  function read() {
    const mine = ++gen;
    if (!reading) until = Date.now() + PROFILE_READ_MS;
    reading = Promise.resolve().then(() => core().getState?.("ctx")).then((ctx) => {
      if (mine !== gen || !ctx) return;
      const selected = (Array.isArray(ctx.userProfiles) ? ctx.userProfiles : []).find((p) => p?.selected)?._id || "";
      if (announced && selected !== announced) return;
      id = selected;
      announced = "";
    }).catch(() => {}).finally(() => {
      if (mine === gen) reading = null;
    });
  }

  // Watch for Core events when available. An explicit switch names the selected profile even if its next snapshot
  // is stale. A bare ctx notification holds writes for up to 750 ms, then the last known selection can be used.
  function watch() {
    if (!listening && typeof onCoreEvent === "function") {
      listening = true;
      onCoreEvent((ev) => {
        if (ev?.name === "NewState") {
          if (!Array.isArray(ev.args) || ev.args.includes("ctx")) read();
          return;
        }
        const event = ev?.name === "CoreEvent" ? ev.args?.event : "";
        if (event === "ProfileSwitched" && ev.args.args?.uid) {
          announced = String(ev.args.args.uid);
          read();
        } else if (event === "UserAuthenticated" || event === "UserLoggedOut" || event === "SessionDeleted") {
          id = "";
          announced = "";
          read();
        }
      });
    }
    read();
  }

  const checking = () => !announced && !!reading && Date.now() < until;
  function settled(profile) {
    const selected = announced || id;
    return !profile || (!checking() && (!selected || profile === selected));
  }

  async function wait() {
    while (checking()) {
      let timer;
      try {
        await Promise.race([reading, new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, until - Date.now())); })]);
      } finally { clearTimeout(timer); }
    }
  }

  return { watch, checking, settled, wait };
}
