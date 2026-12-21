import { homedir } from "os";
import { app, shell, ipcRenderer, type WebContents } from "electron";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { getLogger } from "../utils/logger";
import { basename, join } from "path";
import { getUpdateModalTemplate } from "../components/update-modal/updateModal";
import { URLS, IPC_CHANNELS } from "../constants";
import Helpers from "../utils/Helpers";

const SKIPPED_VERSION_KEY = "dxbi.skippedUpdate";
const VERA_ASSET_API_PREFIX = "https://api.github.com/repos/Oldales/vera/releases/assets/";
const VERA_ASSET_PATH_RE = /^\/repos\/Oldales\/vera\/releases\/assets\/\d+$/;

interface ReleaseAsset {
    name: string;
    url?: string;
    browser_download_url: string;
}

class Updater {
    private static logger = getLogger("Updater");
    private static versionCache: string | null = null;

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
                
                if (typeof document !== "undefined") {
                    const modalsContainer = document.getElementsByClassName("modals-container")[0];
                    if (modalsContainer) {
                        modalsContainer.innerHTML = await getUpdateModalTemplate(currentVersion, latestVersion, release.notes);
                        
                        const modal = document.getElementById("updateModalContainer");
                        modal?.querySelectorAll("[data-dismiss]").forEach((el) => {
                            el.addEventListener("click", () => this.skipVersion(latestVersion));
                        });

                        let downloadBtn = document.getElementById("download-update")
                        downloadBtn?.addEventListener("click", () => {
                            this.skipVersion(latestVersion);
                            this.downloadAndExecuteUpdate(downloadBtn as HTMLElement);
                        })
                    }
                } else {
                    const choice = await this.alert(
                        "info",
                        "Update Available for Vera!",
                        `Vera v${latestVersion} is available (current: v${currentVersion}).`,
                        ["Download", "Ignore"],
                    );
                    if (choice === 0 || choice === 1) this.writeSkippedVersion(latestVersion, contents);
                    if (choice === 0) {
                        const filePath = await this.downloadReleaseAssetMain(asset.url || asset.browser_download_url, asset.name);
                        const isSetupOrMac = asset.name.includes("Setup") || asset.name.endsWith(".dmg");
                        if (isSetupOrMac) shell.openPath(filePath);
                        else shell.showItemInFolder(filePath);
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
            else if (process.type === "renderer") {
                try {
                const settings = JSON.parse(localStorage.getItem("dxbi.settings") || "null") || {};
                const user = (JSON.parse(localStorage.getItem("profile") || "null") || {}).auth?.user;
                if (settings.veraProblemLog === true && user?._id) {
                    const staged = JSON.parse(localStorage.getItem("vera.problemPending") || "[]");
                    staged.push({ kind: "update", code: "check", at: Date.now(), account: user.parent_id || user._id });
                    localStorage.setItem("vera.problemPending", JSON.stringify(staged.slice(-20)));
                    void (window as Window & { veraLog?: { flush?: () => void } }).veraLog?.flush?.();
                }
            } catch { /* never in the way of the updater */ }
            }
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

    // Runs in the page (the popup needs it); its alerts go through the main process
    private static alert(type: "info" | "error", title: string, message: string, buttons: string[]): Promise<number> {
        if (typeof document !== "undefined" && ipcRenderer) return ipcRenderer.invoke(IPC_CHANNELS.SHOW_ALERT, type, title, message, buttons);
        return Helpers.showAlert(type, title, message, buttons);
    }

    private static getSkippedVersion(): string | null {
        try { return localStorage.getItem(SKIPPED_VERSION_KEY); } catch { return null; }
    }

    private static skipVersion(version: string): void {
        try { localStorage.setItem(SKIPPED_VERSION_KEY, version); } catch { /* not available */ }
    }

    private static async readSkippedVersion(contents?: WebContents): Promise<string | null> {
        if (typeof localStorage !== "undefined") return this.getSkippedVersion();
        if (!contents || contents.isDestroyed()) return null;
        try {
            const val = await contents.executeJavaScript(`localStorage.getItem(${JSON.stringify(SKIPPED_VERSION_KEY)})`);
            return typeof val === "string" ? val : null;
        } catch {
            return null;
        }
    }

    private static writeSkippedVersion(version: string, contents?: WebContents): void {
        if (typeof localStorage !== "undefined") {
            this.skipVersion(version);
            return;
        }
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
        return { version, notes: data.body || "No release notes available.", assets };
    }

    public static async downloadReleaseAssetMain(assetUrl: string, assetName: string): Promise<string> {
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
        const safeName = basename(String(assetName || ""));
        if (!safeName || safeName === "." || safeName === ".." || safeName !== assetName || /[\\/]/.test(safeName)) {
            throw new Error("Invalid update asset filename.");
        }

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

        const downloadsPath = join(homedir(), "Downloads");
        const filePath = join(downloadsPath, safeName);
        const partial = `${filePath}.download`;
        try {
            const buffer = Buffer.from(await response.arrayBuffer());
            writeFileSync(partial, buffer);
            renameSync(partial, filePath);
            return filePath;
        } catch (err) {
            if (existsSync(partial)) {
                try { unlinkSync(partial); } catch { /* ignore */ }
            }
            throw err;
        }
    }

    /**
     * The latest published release: its version, notes and downloads
     */
    public static async getLatestRelease(): Promise<{ version: string, notes: string, assets: ReleaseAsset[] }> {
        if (process.type === "renderer" && ipcRenderer) {
            return await ipcRenderer.invoke(IPC_CHANNELS.UPDATE_FETCH_LATEST);
        }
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

    public static async downloadAndExecuteUpdate(btnElement: HTMLElement): Promise<void> {
        try {
            btnElement.innerText = "Finding Download...";
            btnElement.style.pointerEvents = "none";

            const asset = await this.getDownloadUrl();
            if (!asset) {
                throw new Error("Could not find a valid download for your Operating System.");
            }

            this.logger.info(`Downloading update: ${asset.name}...`);
            btnElement.innerText = "Downloading...";

            const filePath = process.type === "renderer" && ipcRenderer
                ? await ipcRenderer.invoke(IPC_CHANNELS.UPDATE_DOWNLOAD_ASSET, asset.url, asset.name) as string
                : await this.downloadReleaseAssetMain(asset.url, asset.name);

            this.logger.info(`Download complete: ${filePath}`);
            btnElement.innerText = "Downloaded!";

            const isSetupOrMac = asset.name.includes("Setup") || asset.name.endsWith(".dmg");

            if (isSetupOrMac) {
                this.logger.info("Installer or DMG detected. Executing/Mounting...");
                shell.openPath(filePath); 
            } else {
                this.logger.info("Non-setup file detected. Highlighting in file explorer...");
                shell.showItemInFolder(filePath); 
            }

        } catch (error) {
            this.logger.error(`Update failed: ${(error as Error).message}`);
            btnElement.innerText = "Download Failed";
            btnElement.style.pointerEvents = "auto";
        }
    }

    private static async getDownloadUrl(): Promise<{ url: string, name: string } | null> {
        try {
            const release = await this.getLatestRelease();
            const targetAsset = this.findAsset(release.assets);
            return targetAsset ? { url: targetAsset.url || targetAsset.browser_download_url, name: targetAsset.name } : null;
        } catch (error) {
            this.logger.error(`Failed to fetch release assets: ${(error as Error).message}`);
            return null;
        }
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
