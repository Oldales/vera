import { app } from "electron";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import Updater from "./Updater";
import { getLogger } from "../utils/logger";

// "What's new", once on the first open after an update (rule: vera/proofs/WhatsNewSpec.lean, the same as on phone,
// TV and iPhone). The notes ship inside the app (static/whats-new.md), so they show offline too.

const logger = getLogger("WhatsNew");
const seenPath = () => join(app.getPath("userData"), "vera-whats-new-seen");

export interface WhatsNewStep {
    shows: boolean;
    /** what to save: at once when nothing shows, else when the sheet is on screen */
    newest: number;
}

export function whatsNewStep(seen: number | null, current: number, wasHere: boolean, hasNotes: boolean): WhatsNewStep {
    const updated = seen !== null ? seen < current : wasHere;
    return { shows: hasNotes && updated, newest: Math.max(seen ?? current, current) };
}

/** X.Y.Z as one number, without a beta's build number, so a version's notes show once; null: no version */
export function whatsNewOrder(version: string): number | null {
    const m = /^(\d{1,4})\.(\d{1,4})\.(\d{1,6})(?!\d)/.exec(version);
    return m ? (Number(m[1]) * 10_000 + Number(m[2])) * 1_000_000 + Number(m[3]) : null;
}

let wasHere = false;

/** Whether Vera ran on this computer before. Called before the window opens: the window saves its state as it shows. */
export function noteEarlierRuns(): void {
    wasHere = existsSync(join(app.getPath("userData"), "window-state.json"));
}

function readSeen(): number | null {
    if (!existsSync(seenPath())) return null;
    const n = Number(readFileSync(seenPath(), "utf8").trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function save(newest: number): void {
    try { writeFileSync(seenPath(), String(newest)); } catch (err) { logger.warn(`Couldn't save which notes were shown: ${err}`); }
}

function bundledNotes(): string | null {
    // packaged: <app>/static; running from the source tree: the app path is dist/, one level down
    const file = [join(app.getAppPath(), "static", "whats-new.md"), join(app.getAppPath(), "..", "static", "whats-new.md")].find((p) => existsSync(p));
    if (!file) {
        logger.error("whats-new.md is missing from the app.");
        return null;
    }
    return Updater.extractWindowsReleaseNotes(readFileSync(file, "utf8"));
}

/** This version's notes if they're due now, else null (and this version counts as seen) */
export function pendingWhatsNew(): { version: string; notes: string } | null {
    const version = Updater.getCurrentVersion();
    const current = whatsNewOrder(version);
    if (current === null) return null;
    const notes = bundledNotes();
    const step = whatsNewStep(readSeen(), current, wasHere, !!notes);
    if (step.shows && notes) return { version, notes };
    save(step.newest);
    return null;
}

/** The sheet is on screen: this version's notes are done with */
export function whatsNewShown(): void {
    const current = whatsNewOrder(Updater.getCurrentVersion());
    if (current !== null) save(whatsNewStep(readSeen(), current, wasHere, true).newest);
}
