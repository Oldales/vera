import Helpers from '../../utils/Helpers';
import { getLogger } from '../../utils/logger';

const logger = getLogger("ExternalPlayerGuard");

// An external player is outside Vera: none of the plugin's own checks (Kids, age limit, 18+) reach it
// once it's open. So they're asked first, and no answer means no.

const HOOK_TIMEOUT_MS = 12000;
/** Where the plugin keeps its data on this device: { [key]: { t, v } } */
const PLUGIN_DATA = "dxbi.data";

interface Viewer { id?: unknown; kids?: unknown; maxAge?: unknown }

const isLimited = (v: Viewer | null | undefined) => !!v && (v.kids === true || Number(v.kids) > 0 || Number(v.maxAge) > 0);

/** Whether the viewer in use is a Kids or age-limited one, or was deleted on another device and waits to be replaced */
export function isRestrictedViewer(): boolean {
    if (document.body?.dataset.dxKids) return true;
    const raw = localStorage.getItem(PLUGIN_DATA);
    if (!raw) return false; // no viewers made here yet
    try {
        const viewers = JSON.parse(raw)?.viewers?.v;
        if (!viewers) return false;
        // (the plugin's own order: viewers.current())
        const list: Viewer[] = Array.isArray(viewers.list) ? viewers.list.filter(Boolean) : [];
        const picked = list.find((v) => v.id === viewers.current);
        if (picked) return isLimited(picked);
        if (viewers.veraHeld && viewers.veraHeld.id === viewers.current) return true;
        return isLimited(list[0]);
    } catch (err) {
        logger.error(`Couldn't read who is watching, so external players stay closed: ${err}`);
        return true;
    }
}

/** Stremio's core has just changed profile and Vera's viewer hasn't followed yet: what's kept here is still the last one's */
const isSwitching = () => !!document.body?.dataset.dxSwitching;

/**
 * Asks the plugin about the title in the player:
 *   window.__veraCanPlayExternal({ url, hash }) → true / "allow" to open it; anything else is a no (a promise is awaited)
 * Without the hook (the plugin is off, still loading or too old) nobody can vouch for the title: that's a no too.
 */
async function pluginAllows(url: string, hash: string): Promise<boolean> {
    // (no backslashes, backticks or bare quotes: Helpers._eval passes this through a template string)
    const asked = encodeURIComponent(JSON.stringify({ url, hash }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<string>((resolve) => { timer = setTimeout(() => resolve("no answer in time"), HOOK_TIMEOUT_MS); });
    try {
        const verdict = await Promise.race([
            Helpers._eval(`(async () => {
                const ask = window.__veraCanPlayExternal;
                if (typeof ask !== "function") return "it has no check to ask";
                const said = await ask(JSON.parse(decodeURIComponent("${asked}")));
                return said === true ? "allow" : said;
            })()`),
            timeout,
        ]);
        if (verdict === "allow") return true;
        logger.warn(`The plugin didn't allow the external player: ${typeof verdict === "string" ? verdict : JSON.stringify(verdict)}`);
        return false;
    } catch (err) {
        logger.error(`Couldn't ask the plugin about the external player: ${err}`);
        return false;
    } finally {
        clearTimeout(timer);
    }
}

/** Whether a stream may leave Vera. hash: the player's address, which says which title the link belongs to */
export async function canOpenExternalPlayer(url: string, hash: string): Promise<boolean> {
    if (isRestrictedViewer()) return false;
    // (the viewer can change while the plugin looks the title up; it waits for a switch itself, so only one since counts)
    return (await pluginAllows(url, hash)) && !isSwitching() && !isRestrictedViewer();
}
