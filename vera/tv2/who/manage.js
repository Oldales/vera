// Vera TV2 Who's watching — PIN/Stremio edit authorization and Add/Edit/Manage profile modals.
if (typeof __VERA_TARGET__ === "undefined" || __VERA_TARGET__ === "tv") {
(function () {
  "use strict";
  if (typeof VERA_TV2 === "undefined" || !VERA_TV2) return;
  const parts = (VERA_TV2._parts = VERA_TV2._parts || {});

  parts.createWhoManage = function createWhoManage(ctx) {
    const {
      esc, hasStremio, hasParentPin, kidLevels, colourPalette,
      viewerColour, viewerInitials, viewerMiniHtml, badgeText,
      canManageProfiles, notify, render, inputs,
    } = ctx;
    const { modalOnKeyDown, openPinPad, openNameKeyboard, openPicturePicker } = inputs;
    // Vera (REV 195): shared rules (viewers.pinLocked: a removed parental PIN leaves no lock; parentPin.mark/still: an
    // answer that lands after an account switch is dropped; ViewerSafetySpec)
    const pinLocked = (x) => (typeof viewers.pinLocked === "function" ? viewers.pinLocked(x) : !!x && !hasStremio() && x.veraPin === "1");
    // (the profile in use still locked: nothing is managed or edited without the parental PIN)
    const lockedNow = () => typeof viewers.lockedNow === "function" && viewers.lockedNow();
    const markNow = () => (typeof parentPin !== "undefined" && parentPin && typeof parentPin.mark === "function" ? parentPin.mark() : null);
    const stillNow = (m) => !m || parentPin.still(m);

    function pinGate({ title, subtitle, minDigits = 4, maxDigits = 4, anchorEl = null, check }) {
      return new Promise((resolve) => {
        let resolved = false;
        const done = (ok) => {
          if (resolved) return;
          resolved = true;
          resolve(ok);
        };
        const modal = openPinPad({
          title,
          subtitle,
          minDigits,
          maxDigits,
          anchorEl,
          async onSubmit(pin) {
            const clean = String(pin || "").replace(/\s/g, "");
            let res;
            try {
              res = await check(clean);
            } catch (_) {
              return { ok: false, error: "Couldn't check the PIN. Try again." };
            }
            if (res === true || (res && res.ok === true)) {
              done(true);
              return true;
            }
            return { ok: false, error: (res && res.error) || "Wrong PIN. Try again." };
          },
        });
        const origClose = modal.close.bind(modal);
        modal.close = (restoreFocus) => {
          origClose(restoreFocus);
          done(false);
        };
      });
    }

    async function verifyParentPin(why, anchorEl) {
      if (!hasParentPin()) return true;
      return pinGate({
        title: "Parental PIN",
        subtitle: why || "Enter the parental PIN.",
        minDigits: 4,
        maxDigits: 8,
        anchorEl,
        async check(clean) {
          const at = markNow();
          const saved = store.get("parentPin", null);
          if (typeof parentPin.verify === "function") {
            const res = await parentPin.verify(clean, saved);
            if (!stillNow(at)) return false;
            if (res.ok) return true;
            if (res.locked) return { ok: false, error: `Too many tries. Wait ${Math.ceil((res.retryAfterMs || 30000) / 1000)}s.` };
            return false;
          }
          const hash = await parentPin.hash(clean);
          return stillNow(at) && hash === saved && store.get("parentPin", null) === saved;
        },
      });
    }

    // When the main (Admin) profile is already unlocked on TV, Stremio exposes no stateless verifyPin endpoint.
    // Let the owner either set a Vera parental PIN right here or continue editing as the main profile.
    function confirmAdminStremioEdit(viewer, anchorEl) {
      const canSetParentPin = typeof parentPin !== "undefined" && !!parentPin;
      return new Promise((resolve) => {
        let resolved = false;
        let acting = false;
        const done = (ok) => {
          if (resolved) return;
          resolved = true;
          resolve(ok);
        };
        VERA_TV2.openModal({
          kind: "center",
          className: "vera-tv2-who-stremio-pin",
          anchorEl,
          onKeyDown: modalOnKeyDown,
          html: `
            <h2>${esc(viewer.name)}'s PIN</h2>
            <p>${esc(viewer.name)} has a Stremio PIN. Set a Vera parental PIN to lock profile editing on this TV, or continue editing as the main profile.</p>
            ${canSetParentPin ? `<button type="button" class="vera-tv2-row" data-spin-setpin data-autofocus><span>Set parental PIN</span><b>Recommended</b></button>` : ""}
            <button type="button" class="vera-tv2-row" data-spin-continue${canSetParentPin ? "" : " data-autofocus"}><span>Continue as main profile</span></button>
            <div class="vera-tv2-btns">
              <button type="button" class="vera-tv2-btn" data-spin-cancel>Cancel</button>
            </div>`,
          onMount(sheet, entry) {
            sheet.addEventListener("click", async (e) => {
              if (acting) return;
              if (e.target.closest("[data-spin-setpin]")) {
                acting = true;
                entry.close(false);
                try {
                  const ok = await setOrChangeParentPin(anchorEl);
                  done(!!(ok && hasParentPin()));
                } catch (_) {
                  done(false);
                }
                return;
              }
              if (e.target.closest("[data-spin-continue]")) {
                acting = true;
                entry.close(false);
                done(true);
                return;
              }
              if (e.target.closest("[data-spin-cancel]")) entry.close(true);
            });
          },
          onClose() {
            if (!acting) done(false);
          },
        });
      });
    }

    async function verifyStremioPin(viewer, anchorEl) {
      const isCurrent = viewer.id === viewers.current().id;
      const isLocked = typeof veraStremio.locked === "function" && veraStremio.locked();
      let check = null;
      if (typeof veraStremio.verifyPin === "function") {
        check = (pin) => veraStremio.verifyPin(viewer.id, pin);
      } else if (isCurrent && isLocked && typeof veraStremio.unlock === "function") {
        check = (pin) => veraStremio.unlock(viewer.id, pin);
      }
      if (!check) {
        if (veraStremio.adminNow() && !isLocked) {
          return confirmAdminStremioEdit(viewer, anchorEl);
        }
        notify(`${viewer.name} has a Stremio PIN. Set a parental PIN to edit it on this TV.`);
        return false;
      }
      return pinGate({
        title: `${viewer.name}'s PIN`,
        subtitle: `Editing ${viewer.name} needs their Stremio PIN.`,
        minDigits: 4,
        maxDigits: 4,
        anchorEl,
        check,
      });
    }

    function stremioLocked() {
      return hasStremio() && typeof veraStremio.locked === "function" && !!veraStremio.locked();
    }

    // Shared authorization gate for Edit profile from both Hold-OK and Manage profiles.
    async function authorizeEdit(viewer, anchorEl, { parentOk = false } = {}) {
      if (!viewer) return false;
      const stremioOn = hasStremio();
      const ownLookOnly = stremioOn && !veraStremio.adminNow();
      if (ownLookOnly && viewer.id !== viewers.current().id) {
        notify("Only the main profile can edit other profiles.");
        return false;
      }
      const lockedVera = pinLocked(viewer);
      const lockedStremio = stremioOn && viewer.stremioPin === "1";
      if (stremioOn && !ownLookOnly && stremioLocked()) {
        if (lockedStremio) {
          const unlocked = await verifyStremioPin(viewer, anchorEl);
          if (!unlocked || !veraStremio.adminNow()) return false;
          if (hasParentPin() && !parentOk) {
            const pOk = await verifyParentPin(`Editing ${viewer.name} needs the parental PIN.`, anchorEl);
            if (!pOk || !veraStremio.adminNow()) return false;
          }
          return true;
        }
        notify("Unlock the main profile first to edit profiles.");
        return false;
      }
      if (lockedVera && !hasParentPin()) {
        notify(`${viewer.name} is locked, and this device hasn't the parental PIN yet.`);
        return false;
      }
      const lockedHere = lockedNow();
      if (lockedHere && !hasParentPin()) {
        notify("Open a profile first: editing profiles needs the parental PIN, and this device hasn't one.");
        return false;
      }
      if (hasParentPin() && (lockedVera || lockedHere || lockedStremio || (!ownLookOnly && viewers.anyKids()))) {
        if (!parentOk) {
          const ok = await verifyParentPin(`Editing ${viewer.name} needs the parental PIN.`, anchorEl);
          if (!ok) return false;
        }
        if (stremioOn && !ownLookOnly && (!veraStremio.adminNow() || stremioLocked())) {
          notify("Unlock the main profile first to edit profiles.");
          return false;
        }
        return true;
      }
      if (lockedStremio) {
        const ok = await verifyStremioPin(viewer, anchorEl);
        if (!ok) return false;
        if (!ownLookOnly && (!veraStremio.adminNow() || stremioLocked())) return false;
        return true;
      }
      return true;
    }

    async function setOrChangeParentPin(anchorEl) {
      if (typeof parentPin.mayCreate === "function" && !parentPin.mayCreate()) {
        notify(parentPin.createRefused());
        return false;
      }
      if (hasParentPin()) {
        const ok = await verifyParentPin("Enter your current parental PIN.", anchorEl);
        if (!ok) return false;
      }
      return new Promise((resolve) => {
        let resolved = false;
        const done = (ok) => {
          if (resolved) return;
          resolved = true;
          resolve(ok);
        };
        const modal = openPinPad({
          title: hasParentPin() ? "Change parental PIN" : "Set parental PIN",
          subtitle: "Use 4 to 8 digits.",
          minDigits: 4,
          maxDigits: 8,
          allowEmpty: hasParentPin(),
          anchorEl,
          async onSubmit(pin) {
            const clean = String(pin || "").replace(/\s/g, "");
            const at = markNow();
            const was = store.get("parentPin", null);
            const put = (hash) => (typeof parentPin.put === "function" ? parentPin.put(hash) : store.set("parentPin", hash));
            if (!clean) {
              // Vera (REV 195): its "Ask for the PIN" locks go with it (parentPin.put), never left with nothing to open them
              put(null);
              notify("Parental PIN removed");
              done(true);
              return true;
            }
            if (!/^\d{4,8}$/.test(clean)) return { ok: false, error: "Use 4 to 8 digits." };
            const hash = await parentPin.hash(clean);
            if (!stillNow(at) || store.get("parentPin", null) !== was) {
              done(false);
              return { ok: false, error: "The account changed. Try again." };
            }
            put(hash);
            notify("Parental PIN saved");
            done(true);
            return true;
          },
        });
        const origClose = modal.close.bind(modal);
        modal.close = (restoreFocus) => {
          origClose(restoreFocus);
          done(false);
        };
      });
    }

    function openEditProfile(viewerId, anchorEl = null, release = null) {
      const doneRelease = () => { if (release) release(); };
      const v = viewers.list();
      const viewer = v.list.find((x) => x.id === viewerId);
      if (!viewer) { doneRelease(); return; }
      const stremioOn = hasStremio();
      const ownLookOnly = stremioOn && !veraStremio.adminNow();
      if (ownLookOnly && viewer.id !== viewers.current().id) {
        notify("Only the main profile can edit other profiles.");
        doneRelease();
        return;
      }

      const colours = colourPalette();
      const levels = kidLevels();
      const ages = [0, ...levels.map((l) => l.age)];
      const draft = {
        name: String(viewer.name || ""),
        colour: viewerColour(viewer),
        icon: typeof veraPicture === "function" ? veraPicture(viewer) : (viewer.icon || ""),
        avatarImage: typeof veraImage === "function" ? veraImage(viewer) : (viewer.avatarImage || ""),
        kids: Number(viewer.kids) || 0,
        veraPin: !stremioOn && viewer.veraPin === "1",
        stremioPinCurrent: stremioOn && viewer.stremioPin === "1",
        stremioPinNext: undefined,
      };
      const canDelete = !ownLookOnly && v.list.length > 1 && !(stremioOn && viewer.stremioMaster === "1");

      const avatarPreview = () => {
        if (draft.avatarImage) {
          return `${esc(viewerInitials(draft.name))}<img class="vera-avatar-img" src="${esc(draft.avatarImage)}" alt="" decoding="async" referrerpolicy="no-referrer">`;
        }
        if (draft.icon) return `<span class="vera-pic-big">${esc(draft.icon)}</span>`;
        return esc(viewerInitials(draft.name));
      };
      const kidsLabel = () => {
        const l = levels.find((x) => x.age === draft.kids);
        return l ? l.label : "Off";
      };
      const pinLabel = () => {
        if (stremioOn) {
          if (draft.stremioPinNext === "") return "Off (pending save)";
          if (draft.stremioPinNext) return "On (new PIN)";
          return draft.stremioPinCurrent ? "On" : "Off";
        }
        return draft.veraPin ? "On" : "Off";
      };

      const buildHtml = (status = "") => `
        <div class="vera-tv2-who-edit-head">
          <div class="vera-tv2-who-edit-avatar" style="background:${esc(draft.colour)}">${avatarPreview()}</div>
          <div><h2>Edit profile</h2></div>
        </div>
        ${ownLookOnly ? "" : `<button type="button" class="vera-tv2-row" data-edit-name data-autofocus><span>Name</span><b>${esc(draft.name || "Enter name")}</b></button>`}
        <div class="vera-tv2-swatches" role="group" aria-label="Profile colour">
          ${colours.map((c, i) => `<button type="button" class="vera-tv2-swatch" style="background:${esc(c)}" data-edit-colour="${esc(c)}" aria-label="Colour ${i + 1}"${ownLookOnly && i === 0 ? " data-autofocus" : ""}>${c.toLowerCase() === draft.colour.toLowerCase() ? "✓" : ""}</button>`).join("")}
        </div>
        <button type="button" class="vera-tv2-row" data-edit-pic><span>Picture</span><b>${draft.avatarImage ? "Custom image" : draft.icon ? esc(draft.icon) : "Initials"}</b></button>
        ${ownLookOnly ? "" : `
          <button type="button" class="vera-tv2-row" data-edit-kids><span>Kids age limit</span><b>${esc(kidsLabel())}</b></button>
          <button type="button" class="vera-tv2-row" data-edit-pin><span>${stremioOn ? "Profile PIN" : "Ask for PIN to open"}</span><b>${esc(pinLabel())}</b></button>
          ${!stremioOn ? `<button type="button" class="vera-tv2-row" data-edit-parentpin><span>Parental PIN</span><b>${hasParentPin() ? "Change" : "Set"}</b></button>` : ""}
        `}
        <p class="vera-tv2-pin-status" role="status">${esc(status)}</p>
        <div class="vera-tv2-btns">
          ${canDelete ? `<button type="button" class="vera-tv2-btn vera-tv2-who-danger" data-edit-delete>Delete profile</button>` : ""}
          <button type="button" class="vera-tv2-btn" data-edit-cancel>Cancel</button>
          <button type="button" class="vera-tv2-btn" data-edit-save>Save</button>
        </div>`;

      let saving = false;
      return VERA_TV2.openModal({
        kind: "center",
        className: "vera-tv2-who-edit",
        anchorEl,
        html: buildHtml(),
        onKeyDown: modalOnKeyDown,
        onClose: doneRelease,
        onMount(sheet, entry) {
          const refresh = (focusSel, status = "") => entry.update(buildHtml(status), focusSel);

          sheet.addEventListener("click", async (e) => {
            if (saving) return;
            if (e.target.closest("[data-edit-cancel]")) { entry.close(true); return; }
            if (e.target.closest("[data-edit-name]")) {
              openNameKeyboard({
                title: "Profile name",
                initialValue: draft.name,
                anchorEl: sheet.querySelector("[data-edit-name]"),
                onDone(next) {
                  if (next) draft.name = next;
                  refresh("[data-edit-name]");
                },
              });
              return;
            }
            const sw = e.target.closest("[data-edit-colour]");
            if (sw) {
              draft.colour = sw.dataset.editColour;
              refresh(`[data-edit-colour="${CSS && CSS.escape ? CSS.escape(draft.colour) : draft.colour}"]`);
              return;
            }
            if (e.target.closest("[data-edit-pic]")) {
              openPicturePicker(draft, {
                viewerId: viewer.id,
                anchorEl: sheet.querySelector("[data-edit-pic]"),
                onPick: () => refresh("[data-edit-pic]"),
              });
              return;
            }
            if (e.target.closest("[data-edit-kids]")) {
              draft.kids = ages[(ages.indexOf(draft.kids) + 1) % ages.length];
              refresh("[data-edit-kids]");
              return;
            }
            if (e.target.closest("[data-edit-pin]")) {
              if (stremioOn) {
                openPinPad({
                  title: `${draft.name || viewer.name}'s PIN`,
                  subtitle: "Enter a 4-digit PIN.",
                  minDigits: 4,
                  maxDigits: 4,
                  allowEmpty: draft.stremioPinCurrent || !!draft.stremioPinNext,
                  anchorEl: sheet.querySelector("[data-edit-pin]"),
                  async onSubmit(pin) {
                    const clean = String(pin || "").replace(/\s/g, "");
                    if (clean && !/^\d{4}$/.test(clean)) return { ok: false, error: "Use 4 digits." };
                    draft.stremioPinNext = clean;
                    refresh("[data-edit-pin]");
                    return true;
                  },
                });
              } else {
                if (!draft.veraPin && !hasParentPin()) {
                  const ok = await setOrChangeParentPin(sheet.querySelector("[data-edit-pin]"));
                  if (!ok) return;
                }
                draft.veraPin = !draft.veraPin;
                refresh("[data-edit-pin]");
              }
              return;
            }
            if (e.target.closest("[data-edit-parentpin]")) {
              await setOrChangeParentPin(sheet.querySelector("[data-edit-parentpin]"));
              refresh("[data-edit-parentpin]");
              return;
            }
            if (e.target.closest("[data-edit-delete]")) {
              VERA_TV2.openModal({
                kind: "center",
                className: "vera-tv2-who-confirm",
                anchorEl: sheet.querySelector("[data-edit-delete]"),
                onKeyDown: modalOnKeyDown,
                html: `
                  <h2>Delete ${esc(viewer.name)}?</h2>
                  <p>Their watch stats, hidden titles, and local progress will be removed.</p>
                  <div class="vera-tv2-btns">
                    <button type="button" class="vera-tv2-btn" data-del-cancel data-autofocus>Cancel</button>
                    <button type="button" class="vera-tv2-btn vera-tv2-who-danger" data-del-yes>Delete</button>
                  </div>`,
                onMount(cSheet, cEntry) {
                  cSheet.addEventListener("click", async (ce) => {
                    if (ce.target.closest("[data-del-cancel]")) { cEntry.close(true); return; }
                    if (ce.target.closest("[data-del-yes]")) {
                      if (saving) return;
                      saving = true;
                      try {
                        if (hasStremio()) {
                          const r = await veraStremio.remove(viewer.id);
                          if (!r || !r.ok) {
                            cEntry.close(true);
                            refresh("[data-edit-delete]", (r && r.error) || "Couldn't delete profile.");
                            return;
                          }
                          if (typeof viewers.forgetLater === "function") viewers.forgetLater(viewer.id);
                        } else {
                          viewers.remove(viewer.id);
                        }
                        if (typeof store !== "undefined" && store && typeof store.set === "function") {
                          store.set(`stats:${viewer.id}`, null);
                          store.set(`playback:${viewer.id}`, null);
                          store.set(`hidden:${viewer.id}`, null);
                          store.set(`statsHidden:${viewer.id}`, null);
                          if (store.get(`avatarPhoto:${viewer.id}`, null)) store.set(`avatarPhoto:${viewer.id}`, null);
                        }
                        cEntry.close(false);
                        entry.close(false);
                        render();
                        notify(`Deleted ${viewer.name}`);
                      } finally {
                        saving = false;
                      }
                    }
                  });
                },
              });
              return;
            }
            if (e.target.closest("[data-edit-save]")) {
              const cleanName = draft.name.trim().slice(0, 20);
              if (!ownLookOnly && !cleanName) {
                refresh("[data-edit-name]", "Enter a profile name.");
                return;
              }
              if (!ownLookOnly && !stremioOn && draft.veraPin && !hasParentPin()) {
                refresh("[data-edit-pin]", "Set a parental PIN first.");
                return;
              }
              if (stremioOn && !ownLookOnly && (!veraStremio.adminNow() || stremioLocked())) {
                refresh("[data-edit-save]", "Unlock the main profile first.");
                return;
              }
              saving = true;
              try {
                if (stremioOn && !ownLookOnly) {
                  const fields = {};
                  if (cleanName !== viewer.name) fields.name = cleanName;
                  if (draft.stremioPinNext !== undefined) fields.pin = draft.stremioPinNext;
                  const sAvatar = typeof veraStremio.avatarOf === "function" ? veraStremio.avatarOf(draft.avatarImage) : null;
                  if (sAvatar != null) fields.avatar = sAvatar;
                  if (Object.keys(fields).length) {
                    const r = await veraStremio.update(viewer.id, fields);
                    if (!r || !r.ok) {
                      refresh("[data-edit-save]", (r && r.error) || "Couldn't save profile.");
                      return;
                    }
                  }
                } else if (!ownLookOnly && cleanName !== viewer.name) {
                  // Vera (REV 195): a name another viewer has is refused (sync would join the two)
                  if (viewers.rename(viewer.id, cleanName) === false) {
                    refresh("[data-edit-name]", `There's a profile called ${cleanName} already.`);
                    return;
                  }
                }
                const look = { avatarColour: draft.colour, icon: draft.icon || "" };
                const sAvatar = stremioOn && typeof veraStremio.avatarOf === "function" ? veraStremio.avatarOf(draft.avatarImage) : null;
                look.avatarImage = sAvatar != null ? "" : (draft.avatarImage || "");
                if (!ownLookOnly && !stremioOn) look.veraPin = draft.veraPin ? "1" : "";
                viewers.setLook(viewer.id, look);
                if (!ownLookOnly) viewers.setKids(viewer.id, draft.kids || null);
                entry.close(false);
                render(`[data-who-tile="${CSS && CSS.escape ? CSS.escape(viewer.id) : viewer.id}"]`);
                notify("Profile updated");
              } finally {
                saving = false;
              }
            }
          });
        },
      });
    }

    async function openEditWithPinCheck(viewerId, anchorEl, release = null) {
      let handedOff = false;
      try {
        const viewer = viewers.list().list.find((x) => x.id === viewerId);
        if (!viewer) return;
        if (!(await authorizeEdit(viewer, anchorEl))) return;
        openEditProfile(viewerId, anchorEl, release);
        handedOff = true;
      } finally {
        if (!handedOff && release) release();
      }
    }

    async function openAddProfile(anchorEl = null) {
      if (lockedNow()) {
        notify("Open a profile first before adding a profile.");
        return;
      }
      const kidsBlocked = typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && !!restrict.kidsAge() && !restrict.unlocked;
      if (kidsBlocked || (hasParentPin() && typeof viewers.anyKids === "function" && viewers.anyKids())) {
        if (!hasParentPin()) {
          notify("Adding a profile isn't available on a kids profile.");
          return;
        }
        if (!(await verifyParentPin("Adding a profile needs the parental PIN.", anchorEl))) return;
      }
      if (hasStremio() && !veraStremio.adminNow()) {
        notify("Only the main profile can add profiles.");
        return;
      }
      const colours = colourPalette();
      const levels = kidLevels();
      const ages = [0, ...levels.map((l) => l.age)];
      const draft = { name: "", colour: colours[viewers.list().list.length % colours.length], kids: 0 };
      const kidsLabel = () => {
        const l = levels.find((x) => x.age === draft.kids);
        return l ? l.label : "Off";
      };

      const buildHtml = (status = "") => `
        <h2>Add profile</h2>
        <button type="button" class="vera-tv2-row" data-add-name data-autofocus><span>Name</span><b>${esc(draft.name || "Enter name")}</b></button>
        <div class="vera-tv2-swatches" role="group" aria-label="Profile colour">
          ${colours.map((c, i) => `<button type="button" class="vera-tv2-swatch" style="background:${esc(c)}" data-add-colour="${esc(c)}" aria-label="Colour ${i + 1}">${c.toLowerCase() === draft.colour.toLowerCase() ? "✓" : ""}</button>`).join("")}
        </div>
        <button type="button" class="vera-tv2-row" data-add-kids><span>Kids age limit</span><b>${esc(kidsLabel())}</b></button>
        <p class="vera-tv2-pin-status" role="status">${esc(status)}</p>
        <div class="vera-tv2-btns">
          <button type="button" class="vera-tv2-btn" data-add-cancel>Cancel</button>
          <button type="button" class="vera-tv2-btn" data-add-save>Save</button>
        </div>`;

      let saving = false;
      VERA_TV2.openModal({
        kind: "center",
        className: "vera-tv2-who-create",
        anchorEl,
        html: buildHtml(),
        onKeyDown: modalOnKeyDown,
        onMount(sheet, entry) {
          const refresh = (focusSel, status = "") => entry.update(buildHtml(status), focusSel);
          sheet.addEventListener("click", async (e) => {
            if (saving) return;
            if (e.target.closest("[data-add-cancel]")) { entry.close(true); return; }
            if (e.target.closest("[data-add-name]")) {
              openNameKeyboard({
                title: "Profile name",
                initialValue: draft.name,
                anchorEl: sheet.querySelector("[data-add-name]"),
                onDone(next) {
                  draft.name = next;
                  refresh("[data-add-name]");
                },
              });
              return;
            }
            const sw = e.target.closest("[data-add-colour]");
            if (sw) {
              draft.colour = sw.dataset.addColour;
              refresh(`[data-add-colour="${CSS && CSS.escape ? CSS.escape(draft.colour) : draft.colour}"]`);
              return;
            }
            if (e.target.closest("[data-add-kids]")) {
              draft.kids = ages[(ages.indexOf(draft.kids) + 1) % ages.length];
              refresh("[data-add-kids]");
              return;
            }
            if (e.target.closest("[data-add-save]")) {
              const cleanName = draft.name.trim().slice(0, 20);
              if (!cleanName) {
                refresh("[data-add-name]", "Enter a profile name.");
                return;
              }
              saving = true;
              try {
                let newId = null;
                if (hasStremio()) {
                  const r = await veraStremio.create(cleanName);
                  if (!r || !r.ok) {
                    refresh("[data-add-save]", (r && r.error) || "Couldn't create profile.");
                    return;
                  }
                  newId = r.id;
                } else {
                  const created = viewers.add(cleanName);
                  if (!created) {
                    refresh("[data-add-name]", `There's a profile called ${cleanName} already.`);
                    return;
                  }
                  newId = created.id;
                }
                if (newId) {
                  viewers.setLook(newId, { avatarColour: draft.colour });
                  if (draft.kids) viewers.setKids(newId, draft.kids);
                }
                entry.close(false);
                render(newId ? `[data-who-tile="${CSS && CSS.escape ? CSS.escape(newId) : newId}"]` : null);
                notify(`Added ${cleanName}`);
              } finally {
                saving = false;
              }
            }
          });
        },
      });
    }

    async function openManageProfiles(anchorEl = null) {
      if (!canManageProfiles()) {
        notify("Only the main profile can manage profiles.");
        return;
      }
      if (!hasParentPin() && viewers.list().list.some((x) => pinLocked(x))) {
        notify("A profile is locked, and this device hasn't the parental PIN yet.");
        return;
      }
      const lockedHere = lockedNow();
      if (lockedHere && !hasParentPin()) {
        notify("Open a profile first: managing profiles needs the parental PIN, and this device hasn't one.");
        return;
      }
      let parentOk = false;
      if (hasParentPin() && (lockedHere || viewers.anyKids() || viewers.list().list.some((x) => pinLocked(x)))) {
        const ok = await verifyParentPin("Managing profiles needs the parental PIN.", anchorEl);
        if (!ok) return;
        parentOk = true;
      }

      const v = viewers.list();
      const hasVault = typeof veraSyncVaultPrompt === "function" && !(typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && restrict.kidsAge());
      const hasSyncServer = typeof veraSyncServerPrompt === "function" && !(typeof restrict !== "undefined" && restrict && typeof restrict.kidsAge === "function" && restrict.kidsAge());
      const hasDeleteData = hasSyncServer && typeof veraDeleteDataPrompt === "function" && typeof cloudSync !== "undefined" && !!cloudSync.auth();
      const canSetParentPin = typeof parentPin !== "undefined" && !!parentPin;
      const html = `
        <h2>Manage profiles</h2>
        ${v.list.map((x, i) => `
          <button type="button" class="vera-tv2-row" data-mg-pick="${esc(x.id)}"${i === 0 ? " data-autofocus" : ""}>
            <span class="lf">
              <span class="vera-tv2-who-mini" style="background:${esc(viewerColour(x))}">${viewerMiniHtml(x)}</span>
              <span>${esc(x.name)}</span>
            </span>
            <b>${esc(badgeText(x))}</b>
          </button>`).join("")}
        ${canSetParentPin ? `<button type="button" class="vera-tv2-row" data-mg-pin><span>${hasParentPin() ? "Change parental PIN" : "Set parental PIN"}</span><b>${hasParentPin() ? "On" : "Off"}</b></button>` : ""}
        ${hasSyncServer ? `<button type="button" class="vera-tv2-row" data-mg-sync-server><span>Sync server</span><b>Open</b></button>` : ""}
        ${hasVault ? `<button type="button" class="vera-tv2-row" data-mg-vault><span>Encrypted API-key sync</span><b>Open</b></button>` : ""}
        ${hasDeleteData ? `<button type="button" class="vera-tv2-row" data-mg-delete-data><span>Delete my data</span><b>Open</b></button>` : ""}
        <div class="vera-tv2-btns"><button type="button" class="vera-tv2-btn" data-mg-close>Back</button></div>`;

      VERA_TV2.openModal({
        kind: anchorEl ? "anchored" : "center",
        className: "vera-tv2-who-manage",
        anchorEl,
        html,
        onKeyDown: modalOnKeyDown,
        onMount(sheet, entry) {
          sheet.addEventListener("click", async (e) => {
            if (e.target.closest("[data-mg-close]")) { entry.close(true); return; }
            const pick = e.target.closest("[data-mg-pick]");
            if (pick) {
              const id = pick.dataset.mgPick;
              entry.close(false);
              const viewer = viewers.list().list.find((x) => x.id === id);
              if (!viewer) return;
              if (!(await authorizeEdit(viewer, anchorEl, { parentOk }))) return;
              openEditProfile(id, anchorEl);
              return;
            }
            if (e.target.closest("[data-mg-pin]")) {
              entry.close(false);
              await setOrChangeParentPin(anchorEl);
              render();
              return;
            }
            if (e.target.closest("[data-mg-sync-server]")) {
              entry.close(true);
              await veraSyncServerPrompt();
              return;
            }
            if (e.target.closest("[data-mg-vault]")) {
              entry.close(true);
              await veraSyncVaultPrompt();
              return;
            }
            if (e.target.closest("[data-mg-delete-data]")) {
              entry.close(true);
              await veraDeleteDataPrompt();
            }
          });
        },
      });
    }

    return {
      verifyParentPin,
      authorizeEdit,
      openEditProfile,
      openEditWithPinCheck,
      openAddProfile,
      openManageProfiles,
    };
  };
})();
}
