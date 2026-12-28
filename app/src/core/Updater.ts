import { app, shell, type WebContents } from "electron";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "fs";
import { getLogger } from "../utils/logger";
import { basename, join } from "path";
import { URLS } from "../constants";
import Helpers from "../utils/Helpers";

const SKIPPED_VERSION_KEY = "dxbi.skippedUpdate";
const VERA_ASSET_API_PREFIX = "https://api.github.com/repos/Oldales/vera/releases/assets/";
const VERA_ASSET_PATH_RE = /^\/repos\/Oldales\/vera\/releases\/assets\/\d+$/;
const STAGE_DIR_GRACE_MS = 60 * 60 * 1000;

interface ReleaseAsset {
    name: string;
    url?: string;
    browser_download_url: string;
}

class Updater {
    private static logger = getLogger("Updater");
    private static versionCache: string | null = null;
    private static activeStageDirs = new Set<string>();

    /**
     * Check for updates and show update modal if available
     * @param showNoUpdatePrompt - Whether to show a message if no update is available
     */
    public static async checkForUpdates(showNoUpdatePrompt: boolean, contents?: WebContents): Promise<boolean> {
        try {
            const release = await this.getLatestRelease();
            const latestVersion = release.version;
            const currentVersion = this.getCurrentVersion();
            
            // Only offer a version once its download for this computer is up (the app builds
            // finish a few minutes after the release is published)
            const asset = this.findAsset(release.assets);
            if (Helpers.isNewerVersion(latestVersion, currentVersion) && asset) {
                // A version the viewer dismissed isn't offered again at startup, only when they check themselves
                if (!showNoUpdatePrompt && await this.readSkippedVersion(contents) === latestVersion) {
                    this.logger.info(`Update v${latestVersion} was dismissed; not showing it again.`);
                    return false;
                }
                this.logger.info(`Update available: v${latestVersion} (current: v${currentVersion})`);

                const choice = await this.alert(
                    "info",
                    "Update Available for Vera!",
                    `Vera v${latestVersion} is available (current: v${currentVersion}).`,
                    ["Download", "Ignore"],
                );
                if (choice === 1) {
                    this.writeSkippedVersion(latestVersion, contents);
                } else if (choice === 0) {
                    try {
                        await this.downloadAndOpenLatestUpdateMain();
                        this.writeSkippedVersion(latestVersion, contents);
                    } catch (downloadErr) {
                        const msg = downloadErr instanceof Error ? downloadErr.message : String(downloadErr);
                        this.logger.error(`Update download/verification failed: ${msg}`);
                        await this.alert(
                            "error",
                            "Update failed",
                            `Could not download or verify Vera v${latestVersion}:\n\n${msg}`,
                            ["OK"],
                        );
                    }
                }
                return true;
            } else if (showNoUpdatePrompt) {
                await this.alert(
                    "info", 
                    "No update available!", 
                    `You're running the latest version (v${currentVersion}).`, 
                    ["OK"]
                );
            }
            return false;
        } catch (error) {
            this.logger.error(`Failed to check for updates: ${(error as Error).message}`);
            const stage = "try {\n        const settings = JSON.parse(localStorage.getItem(\"dxbi.settings\") || \"null\") || {};\n        const user = (JSON.parse(localStorage.getItem(\"profile\") || \"null\") || {}).auth?.user;\n        if (settings.veraProblemLog === true && user?._id) {\n            const staged = JSON.parse(localStorage.getItem(\"vera.problemPending\") || \"[]\");\n            staged.push({ kind: \"update\", code: \"check\", at: Date.now(), account: user.parent_id || user._id });\n            localStorage.setItem(\"vera.problemPending\", JSON.stringify(staged.slice(-20)));\n            void window.veraLog?.flush?.();\n        }\n    } catch { /* never in the way of the updater */ }";
            if (contents && !contents.isDestroyed()) void contents.executeJavaScript(stage).catch(() => {});
            if (showNoUpdatePrompt) {
                await this.alert(
                    "error",
                    "Update check failed",
                    "Could not check for updates. Please check your internet connection.",
                    ["OK"]
                );
            }
            return false;
        }
    }

    private static alert(type: "info" | "error", title: string, message: string, buttons: string[]): Promise<number> {
        return Helpers.showAlert(type, title, message, buttons);
    }

    private static async readSkippedVersion(contents?: WebContents): Promise<string | null> {
        if (!contents || contents.isDestroyed()) return null;
        try {
            const val = await contents.executeJavaScript(`localStorage.getItem(${JSON.stringify(SKIPPED_VERSION_KEY)})`);
            return typeof val === "string" ? val : null;
        } catch {
            return null;
        }
    }

    private static writeSkippedVersion(version: string, contents?: WebContents): void {
        if (!contents || contents.isDestroyed()) return;
        void contents.executeJavaScript(`try { localStorage.setItem(${JSON.stringify(SKIPPED_VERSION_KEY)}, ${JSON.stringify(version)}); } catch {}`).catch(() => {});
    }

    // Main-only: never expose the GitHub release token to the renderer process.
    private static readUpdateToken(): string {
        if (process.type !== "browser") return "";
        try {
            const tokenFile = join(app.getPath("userData"), "vera-update-token");
            return existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "";
        } catch {
            return "";
        }
    }

    public static async fetchLatestReleaseMain(): Promise<{ version: string, notes: string, assets: ReleaseAsset[] }> {
        const baseHeaders: Record<string, string> = {
            "User-Agent": "Vera",
            "Accept": "application/vnd.github+json",
        };
        const token = this.readUpdateToken();
        let response = await fetch(URLS.RELEASES_API, {
            headers: token ? { ...baseHeaders, Authorization: `Bearer ${token}` } : baseHeaders,
        });
        if (token && (response.status === 401 || response.status === 403)) {
            this.logger.warn(`Update check returned HTTP ${response.status} with token; retrying unauthenticated.`);
            response = await fetch(URLS.RELEASES_API, { headers: baseHeaders });
        }
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        const version = String(data.tag_name || "").replace(/^v/, "");
        this.logger.info(`Latest version available: v${version}`);
        const assets: ReleaseAsset[] = Array.isArray(data.assets)
            ? data.assets.map((a: any) => ({
                name: String(a.name || ""),
                url: typeof a.url === "string" ? a.url : undefined,
                browser_download_url: String(a.browser_download_url || ""),
            }))
            : [];
        const rawBody = typeof data.body === "string" ? data.body : "";
        const notes = this.extractWindowsReleaseNotes(rawBody) ?? "";
        return { version, notes, assets };
    }

    /**
     * Extracts user-facing release notes for Windows from a GitHub release body or `whats-new.md`.
     * Keeps only `### All devices` and `### Windows` inside `## What's new`, merging optional
     * `#### New`, `#### Improved`, and `#### Fixed` categories in canonical order
     * (proved in `vera/proofs/ReleaseNotesSpec.lean`).
     * Returns null when there are no bullets for Windows (including older release formats).
     */
    public static extractWindowsReleaseNotes(body: string | null | undefined): string | null {
        if (typeof body !== "string" || !body.trim()) return null;

        type Buckets = { general: string[]; New: string[]; Improved: string[]; Fixed: string[] };
        const emptyBuckets = (): Buckets => ({ general: [], New: [], Improved: [], Fixed: [] });
        const allBuckets = emptyBuckets();
        const winBuckets = emptyBuckets();

        let inWhatsNew = false;
        let activeBuckets: Buckets | null = null;
        let activeList: string[] | null = null;
        let inBullet = false;

        for (const rawLine of body.replace(/\r\n?/g, "\n").split("\n")) {
            const trimmed = rawLine.trim();

            if (!inWhatsNew) {
                if (/^##\s+what['\u2019]s\s+new$/i.test(trimmed)) {
                    inWhatsNew = true;
                }
                continue;
            }

            if (/^#{1,2}\s+/.test(trimmed)) {
                break;
            }

            const subMatch = /^###\s+(.+)$/.exec(trimmed);
            if (subMatch) {
                const heading = subMatch[1].trim().toLowerCase();
                if (heading === "all devices") activeBuckets = allBuckets;
                else if (heading === "windows") activeBuckets = winBuckets;
                else activeBuckets = null;
                activeList = activeBuckets ? activeBuckets.general : null;
                inBullet = false;
                continue;
            }

            const catMatch = /^####\s+(.+)$/.exec(trimmed);
            if (catMatch) {
                const cat = catMatch[1].trim().toLowerCase();
                if (activeBuckets && cat === "new") activeList = activeBuckets.New;
                else if (activeBuckets && cat === "improved") activeList = activeBuckets.Improved;
                else if (activeBuckets && cat === "fixed") activeList = activeBuckets.Fixed;
                else activeList = null;
                inBullet = false;
                continue;
            }

            if (/^#{5,6}\s+/.test(trimmed)) {
                activeList = null;
                inBullet = false;
                continue;
            }

            if (!trimmed) {
                inBullet = false;
                continue;
            }

            if (!activeList) continue;

            const bulletMatch = /^[-*]\s+(.+)$/.exec(trimmed);
            if (bulletMatch) {
                const text = bulletMatch[1].trim();
                if (text) {
                    activeList.push(`- ${text}`);
                    inBullet = true;
                } else {
                    inBullet = false;
                }
            } else if (inBullet && activeList.length > 0) {
                activeList[activeList.length - 1] = `${activeList[activeList.length - 1]} ${trimmed}`;
            }
        }

        const general = [...allBuckets.general, ...winBuckets.general];
        const groups: Array<{ name: string; items: string[] }> = [
            { name: "New", items: [...allBuckets.New, ...winBuckets.New] },
            { name: "Improved", items: [...allBuckets.Improved, ...winBuckets.Improved] },
            { name: "Fixed", items: [...allBuckets.Fixed, ...winBuckets.Fixed] },
        ].filter((g) => g.items.length > 0);

        if (general.length === 0 && groups.length === 0) return null;
        if (groups.length === 0) return general.join("\n");

        const blocks: string[] = [];
        if (general.length > 0) blocks.push(general.join("\n"));
        for (const { name, items } of groups) {
            blocks.push(`#### ${name}\n${items.join("\n")}`);
        }
        return blocks.join("\n\n");
    }

    private static getCrypto(): typeof import("crypto") {
        const builtin = typeof process.getBuiltinModule === "function"
            ? process.getBuiltinModule("crypto") as typeof import("crypto") | undefined
            : undefined;
        if (builtin) return builtin;
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require("crypto") as typeof import("crypto");
    }

    private static validateAssetUrl(assetUrl: unknown): URL {
        if (typeof assetUrl !== "string" || !assetUrl.startsWith(VERA_ASSET_API_PREFIX)) {
            throw new Error("Refusing unexpected update asset URL.");
        }
        let currentUrl: URL;
        try {
            currentUrl = new URL(assetUrl);
        } catch {
            throw new Error("Refusing unexpected update asset URL.");
        }
        if (currentUrl.origin !== "https://api.github.com" || !VERA_ASSET_PATH_RE.test(currentUrl.pathname) || currentUrl.search || currentUrl.hash) {
            throw new Error("Refusing unexpected update asset URL.");
        }
        return currentUrl;
    }

    private static validateAssetFilename(assetName: unknown): string {
        const safeName = basename(String(assetName || ""));
        if (!safeName || safeName === "." || safeName === ".." || safeName !== assetName || /[\\/]/.test(safeName)) {
            throw new Error("Invalid update asset filename.");
        }
        return safeName;
    }

    private static async fetchAssetBufferMain(assetUrl: string): Promise<Buffer> {
        const currentUrl = this.validateAssetUrl(assetUrl);
        const token = this.readUpdateToken();
        const fetchWithRedirects = async (startUrl: URL, useToken: boolean): Promise<Response> => {
            let url = new URL(startUrl.toString());
            const origin0 = url.origin;
            for (let hop = 0; hop <= 5; hop++) {
                const headers: Record<string, string> = { "User-Agent": "Vera" };
                if (url.origin === origin0) {
                    headers["Accept"] = "application/octet-stream";
                    if (useToken && token) headers["Authorization"] = `Bearer ${token}`;
                }
                const res = await fetch(url.toString(), { headers, redirect: "manual" });
                if (res.status >= 300 && res.status < 400) {
                    const location = res.headers.get("location");
                    if (!location) throw new Error(`Redirect without Location (HTTP ${res.status})`);
                    const next = new URL(location, url);
                    if (next.protocol !== "https:") throw new Error(`Refusing non-HTTPS redirect: ${next.protocol}`);
                    url = next;
                    continue;
                }
                return res;
            }
            throw new Error("Too many redirects downloading update asset.");
        };

        let response = await fetchWithRedirects(currentUrl, Boolean(token));
        if (token && (response.status === 401 || response.status === 403)) {
            this.logger.warn(`Update asset download returned HTTP ${response.status} with token; retrying unauthenticated.`);
            response = await fetchWithRedirects(currentUrl, false);
        }
        if (!response.ok) throw new Error(`Download failed: HTTP ${response.status} ${response.statusText}`);
        return Buffer.from(await response.arrayBuffer());
    }

    public static parseSha256Sum(sumsText: string, assetName: string): string | null {
        const lines = String(sumsText || "").split(/\r?\n/);
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith("#")) continue;
            const match = /^([a-fA-F0-9]{64})\s+[* ]?(.+)$/.exec(line);
            if (!match) continue;
            const digest = match[1].toLowerCase();
            const listed = match[2].trim().replace(/^\.\//, "");
            if (listed === assetName) return digest;
        }
        return null;
    }

    private static pruneOldUpdateDirs(updatesRoot: string, graceMs = STAGE_DIR_GRACE_MS): void {
        const now = Date.now();
        try {
            for (const entry of readdirSync(updatesRoot, { withFileTypes: true })) {
                if (!entry.isDirectory() || !entry.name.startsWith("stage-")) continue;
                const fullPath = join(updatesRoot, entry.name);
                if (this.activeStageDirs.has(fullPath)) continue;
                try {
                    const st = statSync(fullPath);
                    if (now - st.mtimeMs < graceMs) continue;
                    rmSync(fullPath, { recursive: true, force: true });
                } catch { /* ignore locked/in-use dir */ }
            }
        } catch { /* ignore */ }
    }

    private static createPrivateUpdateDir(): string {
        const updatesRoot = join(app.getPath("userData"), "updates");
        mkdirSync(updatesRoot, { recursive: true, mode: 0o700 });
        this.pruneOldUpdateDirs(updatesRoot);
        const dir = mkdtempSync(join(updatesRoot, "stage-"));
        this.activeStageDirs.add(dir);
        return dir;
    }

    public static async downloadReleaseAssetMain(assetUrl: string, assetName: string, destDir?: string): Promise<string> {
        this.validateAssetUrl(assetUrl);
        const safeName = this.validateAssetFilename(assetName);
        const buffer = await this.fetchAssetBufferMain(assetUrl);

        const ownDir = !destDir;
        const targetDir = destDir ?? this.createPrivateUpdateDir();
        const filePath = join(targetDir, safeName);
        const partial = `${filePath}.download`;
        try {
            writeFileSync(partial, buffer, { mode: 0o600 });
            renameSync(partial, filePath);
            return filePath;
        } catch (err) {
            if (existsSync(partial)) {
                try { unlinkSync(partial); } catch { /* ignore */ }
            }
            if (ownDir) {
                try { rmSync(targetDir, { recursive: true, force: true }); } catch { /* ignore */ }
            }
            throw err;
        } finally {
            if (ownDir) this.activeStageDirs.delete(targetDir);
        }
    }

    public static async downloadVerifiedReleaseAssetMain(
        assetUrl: string,
        assetName: string,
        checksumAssetUrl?: string,
    ): Promise<string> {
        this.validateAssetUrl(assetUrl);
        const safeName = this.validateAssetFilename(assetName);

        let sumsUrl = typeof checksumAssetUrl === "string" && checksumAssetUrl ? checksumAssetUrl : "";
        if (!sumsUrl) {
            const release = await this.fetchLatestReleaseMain();
            const sumsAsset = this.findChecksumAsset(release.assets);
            sumsUrl = sumsAsset?.url || "";
        }
        if (!sumsUrl) {
            throw new Error("Update verification failed: SHA256SUMS.txt is missing from this release.");
        }

        const sumsText = (await this.fetchAssetBufferMain(sumsUrl)).toString("utf8");
        const expectedDigest = this.parseSha256Sum(sumsText, safeName);
        if (!expectedDigest) {
            throw new Error(`Update verification failed: SHA256SUMS.txt has no checksum entry for ${safeName}.`);
        }

        const stageDir = this.createPrivateUpdateDir();
        try {
            const filePath = await this.downloadReleaseAssetMain(assetUrl, safeName, stageDir);
            const cryptoMod = this.getCrypto();
            const actualDigest = cryptoMod.createHash("sha256").update(readFileSync(filePath)).digest("hex").toLowerCase();
            const expectedBuf = Buffer.from(expectedDigest, "hex");
            const actualBuf = Buffer.from(actualDigest, "hex");
            const matches = expectedBuf.length === actualBuf.length && cryptoMod.timingSafeEqual(expectedBuf, actualBuf);
            if (!matches) {
                throw new Error(`Update verification failed: SHA-256 mismatch for ${safeName}.`);
            }
            return filePath;
        } catch (err) {
            try { rmSync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
            throw err;
        } finally {
            this.activeStageDirs.delete(stageDir);
        }
    }

    /**
     * Resolve the latest release directly in main, reject downgrades / same-version installs,
     * enforce Oldales/vera release asset URLs, and verify SHA-256 inside an app-private temp folder.
     */
    public static async downloadVerifiedLatestReleaseMain(): Promise<{ filePath: string; assetName: string; version: string }> {
        const release = await this.fetchLatestReleaseMain();
        const currentVersion = this.getCurrentVersion();
        if (!Helpers.isNewerVersion(release.version, currentVersion)) {
            throw new Error(
                `Refusing update: latest release v${release.version} is not newer than current v${currentVersion}.`,
            );
        }

        const asset = this.findAsset(release.assets);
        if (!asset) {
            throw new Error("Could not find a valid update asset for this operating system.");
        }
        const sumsAsset = this.findChecksumAsset(release.assets);
        if (!sumsAsset) {
            throw new Error("Update verification failed: SHA256SUMS.txt is missing from this release.");
        }

        const assetUrl = asset.url || asset.browser_download_url;
        const sumsUrl = sumsAsset.url || sumsAsset.browser_download_url;
        this.validateAssetUrl(assetUrl);
        this.validateAssetUrl(sumsUrl);
        const safeName = this.validateAssetFilename(asset.name);

        const filePath = await this.downloadVerifiedReleaseAssetMain(assetUrl, safeName, sumsUrl);
        return { filePath, assetName: safeName, version: release.version };
    }

    public static async openVerifiedUpdateMain(filePath: string, assetName: string): Promise<void> {
        const isSetupOrMac = assetName.includes("Setup") || assetName.endsWith(".dmg");
        if (isSetupOrMac) {
            const openError = await shell.openPath(filePath);
            if (openError) {
                this.logger.error(`Failed to open verified update ${filePath}: ${openError}`);
                throw new Error(`Failed to open update installer: ${openError}`);
            }
        } else {
            shell.showItemInFolder(filePath);
        }
    }

    public static async downloadAndOpenLatestUpdateMain(): Promise<string> {
        const { filePath, assetName } = await this.downloadVerifiedLatestReleaseMain();
        await this.openVerifiedUpdateMain(filePath, assetName);
        return filePath;
    }

    /**
     * The latest published release: its version, notes and downloads
     */
    public static async getLatestRelease(): Promise<{ version: string, notes: string, assets: ReleaseAsset[] }> {
        return await this.fetchLatestReleaseMain();
    }

    /**
     * Get the current installed version
     */
    public static getCurrentVersion(): string {
        if (this.versionCache) {
            return this.versionCache;
        }
        
        try {
            this.versionCache = readFileSync(
                join(__dirname, "../", "../", "version"), 
                "utf-8"
            ).trim();
            return this.versionCache;
        } catch (error) {
            this.logger.error(`Failed to read version file: ${(error as Error).message}`);
            return "0.0.0";
        }
    }

    private static findChecksumAsset(assets: ReleaseAsset[]): ReleaseAsset | undefined {
        return assets.find((a) => a.name === "SHA256SUMS.txt");
    }

    // The download for this computer among a release's files
    private static findAsset(assets: ReleaseAsset[]) {
        const arm = process.arch === "arm64";
        if (process.platform === "win32") {
            return assets.find((a) => a.name.includes("Setup") && a.name.endsWith(".exe"))
                || assets.find((a) => a.name.endsWith(".exe"));
        }
        if (process.platform === "darwin") return assets.find((a) => a.name.includes("arm64") === arm && a.name.endsWith(".dmg"));
        if (process.platform === "linux") return assets.find((a) => a.name.includes("arm64") === arm && a.name.endsWith(".AppImage"));
        return undefined;
    }
}

export default Updater;
