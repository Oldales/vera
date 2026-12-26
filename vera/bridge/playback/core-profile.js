// Which Stremio profile the core has selected, known without waiting: asked right before a playback's place or "watched"
// is written. The core changes profile first and Vera's own viewer follows a moment later; in between, a write would land
// in the next profile (PlaybackProgressSpec.lean, mayWrite). "" while it isn't known: then nothing is held back.

export function createCoreProfile({ core, onCoreEvent } = {}) {
  let id = "";
  let gen = 0;
  let listening = false;

  async function read() {
    const mine = ++gen;
    const get = core().getState;
    if (!get) return;
    let ctx = null;
    try { ctx = await get("ctx"); } catch (_) { return; }
    if (mine !== gen || !ctx) return;
    id = (Array.isArray(ctx.userProfiles) ? ctx.userProfiles : []).find((p) => p?.selected)?._id || "";
  }

  // As a playback begins. Without the core's events nothing would say when it changes, so nothing is remembered.
  function watch() {
    if (typeof onCoreEvent !== "function") return;
    if (!listening) {
      listening = true;
      onCoreEvent((ev) => {
        if (ev?.name === "NewState") {
          if (!Array.isArray(ev.args) || ev.args.includes("ctx")) read();
          return;
        }
        const event = ev?.name === "CoreEvent" ? ev.args?.event : "";
        if (event === "ProfileSwitched" && ev.args.args?.uid) {
          id = String(ev.args.args.uid);
          read();
        } else if (event === "UserAuthenticated" || event === "UserLoggedOut" || event === "SessionDeleted") {
          id = "";
          read();
        }
      });
    }
    read();
  }

  /** The core is on [profile] (Vera's viewer's own), or one of the two isn't known. */
  const settled = (profile) => !profile || !id || profile === id;

  return { watch, settled };
}
