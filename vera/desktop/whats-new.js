// "What's new" on the computer: once, on the first open after an update. The app decides whether it's due and keeps
// what was shown (app/src/core/WhatsNew.ts); this waits for a quiet moment and draws it.
function createWhatsNew({ api, doc, route, esc, ensureStyle, wait, report }) {
    // Never over the intro, Who's watching, another sheet, the update offer or Stremio's own popups
    const COVERS = '.dx-splash, .dxe-who, .dxe-modal, #updateModalContainer, [class*="modal-container"]';
    const KEYS = ["keydown", "keyup", "keypress"];
    let el = null;
    let hadFocus = null;

    const quiet = () => doc.visibilityState === "visible" && !["player", "intro"].includes(route()) && !doc.querySelector(COVERS);

    function inline(text) {
        return esc(text).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "$1");
    }

    function listHtml(notes) {
        const items = [];
        for (const raw of String(notes).split(/\r?\n/)) {
            const line = raw.trim();
            if (!line) continue;
            if (/^[-*]\s+/.test(line)) items.push(line.replace(/^[-*]\s+/, ""));
            else if (items.length) items[items.length - 1] += " " + line;
        }
        let allTitled = items.length > 0;
        const html = items.map((t) => {
            const m = /^\*\*([^*]+)\*\*\s*(?:[—–:]|--)\s*(.+)$/.exec(t);
            const title = m ? m[1].trim() : "";
            const body = m ? m[2].trim() : "";
            if (title && body) {
                return `<li class="dxe-news-item"><div class="dxe-news-title">${esc(title)}</div><div class="dxe-news-body">${inline(body)}</div></li>`;
            }
            allTitled = false;
            return `<li>${inline(t)}</li>`;
        }).join("");
        return { html, allTitled };
    }

    function close() {
        if (!el) return;
        for (const type of KEYS) doc.removeEventListener(type, onKey, true);
        el.remove();
        el = null;
        if (hadFocus && hadFocus.isConnected) hadFocus.focus({ preventScroll: true });
        hadFocus = null;
    }

    // On the document: a Stremio popup opening underneath takes the focus out of the sheet
    function onKey(e) {
        e.stopPropagation();
        const inside = el.contains(e.target);
        if (!inside) {
            e.preventDefault();
            el.querySelector("[data-act=close]").focus({ preventScroll: true });
        }
        if (e.type !== "keydown") return;
        if (e.key === "Escape" || (e.key === "Enter" && !inside)) {
            e.preventDefault();
            close();
        } else if (e.key === "Tab") {
            e.preventDefault(); // the button is the only stop
        } else {
            const by = { ArrowDown: 60, ArrowUp: -60, PageDown: 240, PageUp: -240 }[e.key];
            if (!by) return;
            e.preventDefault();
            el.querySelector(".dxe-news").scrollTop += by;
        }
    }

    function open({ version, notes }) {
        ensureStyle();
        close();
        hadFocus = doc.activeElement;
        const { html, allTitled } = listHtml(notes);
        el = doc.createElement("div");
        el.className = "dxe-modal";
        el.innerHTML = `
        <div class="dxe-sheet" role="dialog" aria-modal="true" aria-label="What's new in Vera ${esc(version)}">
          <div class="dxe-head"><b>What's new in Vera ${esc(version)}</b></div>
          <ul class="dxe-news${allTitled ? " is-items" : ""}">${html}</ul>
          <div class="dxe-foot"><span class="dxe-spacer"></span><button class="dxe-btn is-primary" data-act="close">Got it</button></div>
        </div>`;
        for (const type of KEYS) doc.addEventListener(type, onKey, true);
        el.addEventListener("click", (e) => {
            if (e.target === el || e.target.closest("[data-act=close]")) close();
        });
        doc.body.append(el);
        el.querySelector("[data-act=close]").focus({ preventScroll: true });
    }

    async function start() {
        if (!api) return; // the picture-in-picture window, or a browser
        const news = await api.pending();
        if (!news) return;
        // Two quiet looks in a row: one screen can close a moment before the next opens
        for (let free = 0; free < 2;) {
            await wait(700);
            free = quiet() ? free + 1 : 0;
        }
        open(news);
        await api.shown();
    }

    return { start: () => start().catch(report), close, isOpen: () => !!el };
}
