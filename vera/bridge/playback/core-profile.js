// The profile Stremio's core has selected, as it last told. The core changes profile a moment before Vera's viewer does:
// a place or "watched" written in between would go to the next viewer. Nothing waits for it: a core that hasn't said is
// "unknown" and holds nothing back, and the few milliseconds between a switch and its event are accepted
// (PlaybackProgressSpec.lean, section 8).
export function createCoreProfile({ core, onCoreEvent } = {}) {
  let id = "";
  let asked = 0;
  let told = 0; // (a snapshot asked for up to here is older than what is known)

  function tell(profile, at) {
    id = profile;
    told = at;
  }

  function look() {
    if (typeof onCoreEvent !== "function") return; // (never told of a switch: what it said once can't be relied on)
    const at = ++asked;
    Promise.resolve().then(() => core().getState?.("ctx")).then((ctx) => {
      if (at > told && Array.isArray(ctx?.userProfiles)) tell(ctx.userProfiles.find((p) => p?.selected)?._id || "", at);
    }).catch(() => {});
  }

  onCoreEvent?.((ev) => {
    const event = ev?.name === "CoreEvent" ? ev.args?.event : "";
    if (event === "ProfileSwitched") tell(String(ev.args.args?.uid || ""), asked);
    else if (event === "UserAuthenticated" || event === "UserLoggedOut" || event === "SessionDeleted") tell("", asked);
    else if (asked && ev?.name === "NewState" && (!Array.isArray(ev.args) || ev.args.includes("ctx"))) look();
  });

  return {
    look,
    /** False only when the core is known to be on another profile than [profile] */
    settled: (profile) => !profile || !id || id === profile,
  };
}
