import { ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../../constants";
import { getUpdateModalTemplate } from "../../components/update-modal/updateModal";
import Helpers from "../../utils/Helpers";
import { getLogger } from "../../utils/logger";

const logger = getLogger("UpdaterClient");
const SKIPPED_VERSION_KEY = "dxbi.skippedUpdate";

interface ReleaseAsset {
    name: string;
    url?: string;
    browser_download_url: string;
}

interface ReleasePayload {
    version: string;
    notes: string;
    assets: ReleaseAsset[];
}

let versionCache: string | null = null;

function findAsset(assets: ReleaseAsset[]): ReleaseAsset | undefined {
    const arm = process.arch === "arm64";
    if (process.platform === "win32") {
        return assets.find((a) => a.name.includes("Setup") && a.name.endsWith(".exe"))
            || assets.find((a) => a.name.endsWith(".exe"));
    }
    if (process.platform === "darwin") return assets.find((a) => a.name.includes("arm64") === arm && a.name.endsWith(".dmg"));
    if (process.platform === "linux") return assets.find((a) => a.name.includes("arm64") === arm && a.name.endsWith(".AppImage"));
    return undefined;
}

function getSkippedVersion(): string | null {
    try { return localStorage.getItem(SKIPPED_VERSION_KEY); } catch { return null; }
}

function skipVersion(version: string): void {
    try { localStorage.setItem(SKIPPED_VERSION_KEY, version); } catch { /* ignore */ }
}

function stageUpdateProblemLog(): void {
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

/** Returns true only once the verified update was downloaded and opened. */
async function downloadAndExecuteUpdate(btnElement: HTMLElement): Promise<boolean> {
    try {
        btnElement.innerText = "Downloading...";
        btnElement.style.pointerEvents = "none";

        // Main process resolves the latest release, verifies version + SHA-256 in an
        // app-private folder, and opens/reveals the verified asset.
        const filePath = await ipcRenderer.invoke(IPC_CHANNELS.UPDATE_DOWNLOAD_AND_OPEN) as string;

        logger.info(`Verified download complete: ${filePath}`);
        btnElement.innerText = "Downloaded!";
        return true;
    } catch (error) {
        logger.error(`Update failed: ${(error as Error).message}`);
        btnElement.innerText = "Download Failed";
        btnElement.style.pointerEvents = "auto";
        return false;
    }
}

export const updaterClient = {
    getCurrentVersion(): string {
        if (versionCache !== null) return versionCache;
        try {
            const v = ipcRenderer.sendSync(IPC_CHANNELS.UPDATE_GET_VERSION);
            versionCache = typeof v === "string" && v ? v : "0.0.0";
        } catch {
            versionCache = "0.0.0";
        }
        return versionCache;
    },

    async checkForUpdates(showNoUpdatePrompt: boolean): Promise<boolean> {
        try {
            const release = await ipcRenderer.invoke(IPC_CHANNELS.UPDATE_FETCH_LATEST) as ReleasePayload;
            const latestVersion = release.version;
            const currentVersion = this.getCurrentVersion();
            const asset = findAsset(release.assets);

            if (Helpers.isNewerVersion(latestVersion, currentVersion) && asset) {
                if (!showNoUpdatePrompt && getSkippedVersion() === latestVersion) {
                    logger.info(`Update v${latestVersion} was dismissed; not showing it again.`);
                    return false;
                }
                logger.info(`Update available: v${latestVersion} (current: v${currentVersion})`);

                const modalsContainer = document.getElementsByClassName("modals-container")[0];
                if (modalsContainer) {
                    modalsContainer.innerHTML = await getUpdateModalTemplate(currentVersion, latestVersion, release.notes);
                    const modal = document.getElementById("updateModalContainer");
                    modal?.querySelectorAll("[data-dismiss]").forEach((el) => {
                        el.addEventListener("click", () => skipVersion(latestVersion));
                    });
                    const downloadBtn = document.getElementById("download-update");
                    downloadBtn?.addEventListener("click", () => {
                        // Skip this version only after it really downloaded, so a failed
                        // download is offered again at the next start.
                        void downloadAndExecuteUpdate(downloadBtn).then((ok) => {
                            if (ok) skipVersion(latestVersion);
                        });
                    });
                }
                return true;
            } else if (showNoUpdatePrompt) {
                await ipcRenderer.invoke(
                    IPC_CHANNELS.SHOW_ALERT,
                    "info",
                    "No update available!",
                    `You're running the latest version (v${currentVersion}).`,
                    ["OK"],
                );
            }
            return false;
        } catch (error) {
            logger.error(`Failed to check for updates: ${(error as Error).message}`);
            stageUpdateProblemLog();
            if (showNoUpdatePrompt) {
                await ipcRenderer.invoke(
                    IPC_CHANNELS.SHOW_ALERT,
                    "error",
                    "Update check failed",
                    "Could not check for updates. Please check your internet connection.",
                    ["OK"],
                );
            }
            return false;
        }
    },
};
