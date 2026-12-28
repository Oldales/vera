// "What's new" on Windows, once on the first open after an update (rule: vera/proofs/WhatsNewSpec.lean):
// app/src/core/WhatsNew.ts decides and saves, vera/desktop/whats-new.js waits and draws. Also that every platform's
// build carries the notes.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import * as esbuild from "esbuild";
import { buildRoot } from "../repo.mjs";
import { readWhatsNew } from "../../build-bundles.mjs";

const read = (rel) => fs.readFileSync(join(buildRoot, rel), "utf8");
const plain = (x) => JSON.parse(JSON.stringify(x));

function loadTs(rel, mocks) {
    const { code } = esbuild.transformSync(read(rel), { loader: "ts", format: "cjs", target: "node20" });
    const mod = { exports: {} };
    const require = (spec) => {
        if (spec in mocks) return mocks[spec];
        throw new Error(`Unexpected require(${spec}) from ${rel}`);
    };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require, console, URL, Buffer, setTimeout, process });
    return mod.exports;
}

const NOTES = "## What's new\n\n### All devices\n- For **everyone** <b>\n\n### TV\n- TV only\n\n### Windows\n- For `Windows`\n";

/** One install: a data folder that stays while Vera is opened again, at any version */
function computer(t) {
    const root = fs.mkdtempSync(join(tmpdir(), "vera-whats-new-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const userData = join(root, "data");
    const appPath = join(root, "app");
    fs.mkdirSync(userData);
    fs.mkdirSync(join(appPath, "static"), { recursive: true });
    const logger = { getLogger: () => ({ info() {}, warn(m) { throw new Error(m); }, error() {} }) };
    return {
        userData,
        open(version, notes = NOTES) {
            if (notes === null) fs.rmSync(join(appPath, "static", "whats-new.md"), { force: true });
            else fs.writeFileSync(join(appPath, "static", "whats-new.md"), notes);
            const { default: Updater } = loadTs("app/src/core/Updater.ts", {
                electron: { app: {}, shell: {}, BrowserWindow: {} }, fs, os: {}, path: { join, basename() {}, dirname() {} }, crypto: {}, https: {}, stream: {}, "stream/promises": {},
                "./Properties": {}, "../utils/logger": { ...logger, default: {} }, "../utils/Helpers": {}, "../constants": { URLS: {}, IPC_CHANNELS: {} }, "../utils/Security": {}, "../utils/SafeLinks": {},
            });
            const mod = loadTs("app/src/core/WhatsNew.ts", {
                electron: { app: { getPath: () => userData, getAppPath: () => appPath } },
                fs,
                path: { join },
                "./Updater": { default: { getCurrentVersion: () => version, extractWindowsReleaseNotes: Updater.extractWindowsReleaseNotes.bind(Updater) }, __esModule: true },
                "../utils/logger": logger,
            });
            mod.noteEarlierRuns();
            fs.writeFileSync(join(userData, "window-state.json"), "{}"); // the window saves its state as it shows
            return mod;
        },
    };
}

describe("What's new on Windows: when it's due", () => {
    test("a new install shows nothing, and the update after it shows once", (t) => {
        const pc = computer(t);
        assert.equal(pc.open("2.38.623").pendingWhatsNew(), null);
        assert.equal(pc.open("2.38.623").pendingWhatsNew(), null);

        const updated = pc.open("2.38.624");
        assert.deepEqual(plain(updated.pendingWhatsNew()), { version: "2.38.624", notes: "- For **everyone** <b>\n- For `Windows`" });
        updated.whatsNewShown();
        assert.equal(updated.pendingWhatsNew(), null, "a reload doesn't show it again");
        assert.equal(pc.open("2.38.624").pendingWhatsNew(), null);
    });

    test("someone coming from a Vera without this sees it on their first update", (t) => {
        const pc = computer(t);
        fs.writeFileSync(join(pc.userData, "window-state.json"), "{}");
        assert.equal(pc.open("2.38.624").pendingWhatsNew()?.version, "2.38.624");
    });

    test("closed before it could show, it's there on the next open", (t) => {
        const pc = computer(t);
        pc.open("2.38.623").pendingWhatsNew();
        assert.ok(pc.open("2.38.624").pendingWhatsNew());
        assert.ok(pc.open("2.38.624").pendingWhatsNew());
    });

    test("going back a version, another build of the same beta and a version without notes stay quiet", (t) => {
        const pc = computer(t);
        pc.open("2.38.624").pendingWhatsNew();
        assert.equal(pc.open("2.38.623").pendingWhatsNew(), null);
        assert.equal(pc.open("2.38.624").pendingWhatsNew(), null);
        assert.equal(pc.open("2.38.624.12").pendingWhatsNew(), null);
        assert.equal(pc.open("2.38.625", "").pendingWhatsNew(), null);
        assert.equal(pc.open("2.38.626", "## What's new\n\n### TV\n- TV only\n").pendingWhatsNew(), null);
        assert.equal(pc.open("2.38.627", null).pendingWhatsNew(), null);
        assert.ok(pc.open("2.38.628").pendingWhatsNew());
    });

    test("versions are compared as numbers", (t) => {
        const { whatsNewOrder } = computer(t).open("2.38.623");
        assert.ok(whatsNewOrder("2.38.1000") > whatsNewOrder("2.38.999"));
        assert.ok(whatsNewOrder("2.39.0") > whatsNewOrder("2.38.999999"));
        assert.ok(whatsNewOrder("3.0.0") > whatsNewOrder("2.999.0"));
        assert.equal(whatsNewOrder("unknown"), null);
    });
});

describe("What's new on Windows: the sheet", () => {
    // Only what the sheet touches; its look, focus and scrolling are checked in the app
    function node(tag = "div") {
        const on = {};
        return {
            tag, on, isConnected: true, children: [],
            addEventListener(type, fn) { (on[type] ||= []).push(fn); },
            fire(type, e = {}) {
                const event = { type, target: this, stopped: false, prevented: false, stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; }, ...e };
                for (const fn of on[type] || []) fn(event);
                return event;
            },
            focus() { this.doc.activeElement = this; },
            remove() { this.isConnected = false; this.doc.body.children = this.doc.body.children.filter((c) => c !== this); },
            append(c) { this.children.push(c); },
            removeEventListener(type, fn) { on[type] = (on[type] || []).filter((f) => f !== fn); },
            contains(t) { return t === this || t === this.button; },
            closest: () => null,
            querySelector(sel) { return sel === ".dxe-news" ? this.list : this.button; },
        };
    }

    function page(news = { version: "2.38.624", notes: "- For **everyone** <b>\n  and more\n- For `Windows`" }) {
        const now = { route: "board", cover: null, shown: 0, errors: [] };
        const doc = Object.assign(node("document"), {
            visibilityState: "visible",
            body: node("body"),
            createElement(tag) {
                const el = Object.assign(node(tag), { doc, list: { scrollTop: 0 }, button: Object.assign(node("button"), { doc }) });
                el.button.closest = (sel) => (sel === "[data-act=close]" ? el.button : null);
                return el;
            },
            querySelector: (sel) => (now.cover && sel.split(/,\s*/).includes(now.cover) ? {} : null),
        });
        doc.body.doc = doc;
        const play = doc.activeElement = Object.assign(node("button"), { doc });
        let tick;
        const createWhatsNew = vm.runInNewContext(read("vera/desktop/whats-new.js") + "\ncreateWhatsNew", { console });
        const sheet = createWhatsNew({
            api: { pending: async () => news, shown: async () => { now.shown++; assert.ok(sheet.isOpen(), "saved only once it's on screen"); } },
            doc,
            route: () => now.route,
            esc: (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]),
            ensureStyle() {},
            wait: () => new Promise((r) => { tick = r; }),
            report: (e) => now.errors.push(e),
        });
        const settle = () => new Promise((r) => setImmediate(r));
        const look = async (times = 1) => {
            for (let i = 0; i < times; i++) {
                await settle();
                tick();
                await settle();
            }
        };
        return { doc, now, sheet, look, play, modal: () => doc.body.children[0] };
    }

    test("waits for the intro, Who's watching, the player and an update offer, then shows once", async () => {
        const { doc, now, sheet, look, modal } = page();
        now.cover = ".dx-splash";
        sheet.start();
        await look(3);
        now.cover = null;
        await look(1);
        for (const cover of [".dxe-who", "#updateModalContainer", ".dxe-modal", '[class*="modal-container"]']) { // each opens a moment after the last
            now.cover = cover;
            await look(3);
            now.cover = null;
            await look(1);
        }
        for (const route of ["player", "intro"]) {
            now.route = route;
            await look(3);
        }
        now.route = "board";
        doc.visibilityState = "hidden";
        await look(3);
        assert.equal(sheet.isOpen(), false);
        assert.equal(now.shown, 0);
        doc.visibilityState = "visible";
        await look(2);
        assert.equal(sheet.isOpen(), true);
        assert.equal(now.shown, 1);
        assert.equal(doc.body.children.length, 1);
        assert.match(modal().innerHTML, /<b>What's new in Vera 2\.38\.624<\/b>/);
        assert.ok(modal().innerHTML.includes('<ul class="dxe-news"><li>For <b>everyone</b> &lt;b&gt; and more</li><li>For Windows</li></ul>'));
        assert.deepEqual(now.errors, []);
    });

    test("Got it, Escape and a click outside close it, keys stay inside it, and focus goes back", async () => {
        for (const how of ["button", "escape", "outside", "enter with the focus taken away"]) {
            const { doc, sheet, look, play, modal } = page();
            sheet.start();
            await look(2);
            const el = modal();
            assert.equal(doc.activeElement, el.button);
            const press = (key, target = doc.activeElement) => doc.fire("keydown", { key, target });
            assert.deepEqual([press("1"), press("Enter")].map((e) => [e.stopped, e.prevented]), [[true, false], [true, false]]);
            assert.equal(sheet.isOpen(), true, "Enter on the button is left to the button");
            press("ArrowDown");
            assert.equal(el.list.scrollTop, 60);
            assert.equal(press("Tab").prevented, true);
            doc.activeElement = doc.body; // a Stremio popup opened underneath
            press("ArrowDown");
            assert.equal(el.list.scrollTop, 120);
            assert.equal(doc.activeElement, el.button);
            el.fire("click", { target: node() }); // inside the sheet
            assert.equal(sheet.isOpen(), true);
            if (how === "button") el.fire("click", { target: el.button });
            else if (how === "escape") press("Escape");
            else if (how !== "outside") press("Enter", doc.body);
            else el.fire("click");
            assert.equal(sheet.isOpen(), false, how);
            assert.equal(doc.body.children.length, 0, how);
            assert.equal(doc.activeElement, play, how);
            assert.equal(doc.fire("keydown", { key: "1" }).stopped, false, "keys go on as before");
        }
    });

    test("renders titled bullets as scannable title-and-body items while escaping HTML", async () => {
        const { sheet, look, modal } = page({
            version: "2.38.624",
            notes: "- **Smarter subtitles** — Turn on for **foreign** <audio>.\n- **Saved indicator**: Shows **Saved** under the box.",
        });
        sheet.start();
        await look(2);
        assert.ok(
            modal().innerHTML.includes(
                '<ul class="dxe-news is-items">' +
                '<li class="dxe-news-item"><div class="dxe-news-title">Smarter subtitles</div><div class="dxe-news-body">Turn on for <b>foreign</b> &lt;audio&gt;.</div></li>' +
                '<li class="dxe-news-item"><div class="dxe-news-title">Saved indicator</div><div class="dxe-news-body">Shows <b>Saved</b> under the box.</div></li>' +
                "</ul>",
            ),
        );
    });

    test("renders grouped New/Improved/Fixed headings and compact **Area:** bullets", async () => {
        const { sheet, look, modal } = page({
            version: "2.38.634",
            notes: "#### New\n- **Player:** Faster seek for **4K** <streams>.\n\n#### Fixed\n- **Subtitles:** Fixed timing drift.",
        });
        sheet.start();
        await look(2);
        assert.ok(
            modal().innerHTML.includes(
                '<div class="dxe-news is-grouped">' +
                '<h4 class="dxe-news-heading">New</h4>' +
                '<ul class="dxe-news-list"><li><b>Player:</b> Faster seek for <b>4K</b> &lt;streams&gt;.</li></ul>' +
                '<h4 class="dxe-news-heading">Fixed</h4>' +
                '<ul class="dxe-news-list"><li><b>Subtitles:</b> Fixed timing drift.</li></ul>' +
                "</div>",
            ),
        );
    });

    test("nothing due draws nothing", async () => {
        const { doc, sheet, now } = page(null);
        await sheet.start();
        assert.equal(doc.body.children.length, 0);
        assert.equal(now.shown, 0);
    });
});

describe("What's new: the notes ship with every app", () => {
    test("the bundles carry the current version's notes, and Android, iOS and Windows take them from there", (t) => {
        assert.match(readWhatsNew("2.38.623", ""), /^## What's new/);
        assert.equal(readWhatsNew("0.0.0", ""), "", "a version without notes has none");
        const tmp = fs.mkdtempSync(join(tmpdir(), "vera-beta-wn-"));
        t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
        const betaFile = join(tmp, "beta.md");
        fs.writeFileSync(betaFile, "## What's new\n\n### All devices\n#### New\n- **Beta:** Fresh build.\n");
        assert.match(readWhatsNew("0.0.0", betaFile), /Fresh build/);
        assert.match(read("tv/app/build.gradle.kts"), /vera\/notes/);
        assert.match(read("ios/project.yml"), /vera\/dist\/mobile\/whats-new\.md/);
        assert.match(read("ios/Dxbi/UI/Notices/WhatsNewView.swift"), /forResource: "whats-new", withExtension: "md"/);
        assert.match(read("app/src/core/WhatsNew.ts"), /"static", "whats-new\.md"/);
    });
});
