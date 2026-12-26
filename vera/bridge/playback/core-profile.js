// The core can select a profile before Vera hears about it. An observed change blocks writes until it resolves.
const PROFILE_READ_MS = 750;

export function createCoreProfile({ core, onCoreEvent, changed = () => {} } = {}) {
  let id = "";
  let announced = "";
  let gen = 0;
  let listening = false;
  let reading = null;
  let notified = false;
  let timer = null;

  function read({ notice = false, fresh = false } = {}) {
    const mine = ++gen;
    notified ||= notice;
    if (!reading && !notified) timer = setTimeout(() => { timer = null; changed(); }, PROFILE_READ_MS);
    reading = Promise.resolve().then(() => core().getState?.("ctx")).then((ctx) => {
      if (mine !== gen || !ctx) return;
      const selected = (Array.isArray(ctx.userProfiles) ? ctx.userProfiles : []).find((p) => p?.selected)?._id || "";
      if (!fresh && announced && selected !== announced) {
        // The snapshot prompted by a switch may still describe the previous profile.
        notified = false;
        return;
      }
      id = selected;
      announced = "";
      notified = false;
    }).catch(() => {}).finally(() => {
      if (mine !== gen) return;
      clearTimeout(timer);
      timer = null;
      reading = null;
      changed();
    });
  }

  function watch() {
    if (!listening && typeof onCoreEvent === "function") {
      listening = true;
      onCoreEvent((ev) => {
        if (ev?.name === "NewState") {
          if (!Array.isArray(ev.args) || ev.args.includes("ctx")) read({ notice: true, fresh: !announced || !reading });
          return;
        }
        const event = ev?.name === "CoreEvent" ? ev.args?.event : "";
        if (event === "ProfileSwitched" && ev.args.args?.uid) {
          announced = String(ev.args.args.uid);
          read({ notice: true });
        } else if (event === "UserAuthenticated" || event === "UserLoggedOut" || event === "SessionDeleted") {
          id = "";
          announced = "";
          read({ notice: true });
        }
      });
    }
    if (!reading) read();
  }

  // Without a notification, a missing snapshot is indistinguishable from a core that sends no profile events.
  const checking = () => notified || timer !== null;
  const settled = (profile) => !profile || (!checking() && (!(announced || id) || profile === (announced || id)));

  async function wait() {
    if (!checking() || !reading) return;
    let timeout;
    try {
      await Promise.race([reading, new Promise((resolve) => { timeout = setTimeout(resolve, PROFILE_READ_MS); })]);
    } finally { clearTimeout(timeout); }
  }

  return { watch, checking, settled, wait };
}
