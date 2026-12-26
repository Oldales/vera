import { contextBridge, ipcRenderer, webFrame } from "electron";
import { updaterClient } from "./api/updaterClient";
import { discordClient } from "./api/discordClient";
import { discordTracker } from "./ui/discordTracker";
import { offerDiscordPresence } from "./ui/discordOffer";
import EmbeddedSubtitles from "../utils/EmbeddedSubtitles";
import AudioTracks from "../utils/AudioTracks";
import { STORAGE_KEYS, IPC_CHANNELS } from "../constants";

// plugin API bridges
import { alertAPI } from './api/alert';
import { settingsAPI } from './api/settings';

// controllers
import { initializeUserSettings, reloadServer, applyUserTheme, loadEnabledPlugins } from "./setup/initialization";
import { addTitleBar, getTransparencyStatus } from "./ui/titleBar";
import { checkSettings } from "./ui/settings/settingsInjector";
import { checkExternalPlayer } from "./ui/externalPlayerInterceptor";
import { externalPlayerTracker } from "./ui/externalPlayerTracker";
import { type ExternalPlayerStatus } from "../interfaces/ExternalPlayerTypes";
import { applyThemeAPI } from "./api/applyTheme";
import { gpuRendererAPI } from "./api/gpuRenderer";
import { externalPlayerAPI } from "./api/externalPlayer";
import { miniPlayerAPI, miniPlayerInfo } from "./api/miniPlayer";
import { downloadsAPI } from "./api/downloads";
import { whatsNewAPI } from "./api/whatsNew";
import { pluginLogger } from "./api/pluginLogger";
import Helpers from "../utils/Helpers";
import { mpvShellEnabled, installMpvShell } from "./mpvShell";

// The picture-in-picture window (core/MiniPlayer.ts): always the browser player, and none of the
// main window's once-per-app work (update checks, Discord status)
const isMini = miniPlayerInfo !== null;

// Playing through mpv: Stremio must find the shell transport before its own scripts run
const nativePlayer = !isMini && mpvShellEnabled();
if (nativePlayer) installMpvShell();

export const stremioEnhancedAPI = {
    ...alertAPI,
    ...settingsAPI,
    ...pluginLogger,
    ...applyThemeAPI,
    ...gpuRendererAPI,
    ...externalPlayerAPI,
    ...miniPlayerAPI,
    ...downloadsAPI,
    ...whatsNewAPI,
};


// Patch the history methods to trigger a hashchange event when they are called
webFrame.executeJavaScript(`
    ['pushState', 'replaceState'].forEach(method => {
        const original = history[method];
        history[method] = function (...args) {
            const result = original.apply(this, args);
            window.dispatchEvent(new Event('hashchange')); 
            return result;
        };
    });
`);

// Vera's bridge for the computer (vera/bridge/desktop-bridge.js, built into static/ by copyComponents.js): the
// same DOCUMENT_START core event hub, reconnect sync and empty-addons retry the phone and TV run. It must be in
// the page before Stremio's scripts are, so it's fetched via sync IPC from main (sandboxed preload has no fs).
// (REV 189: the flag on the bundle's first line and the script named for its file, so an error's stack says
// "dxbi-desktop.js:120" at the bundle's own line 120, which the problem log can keep)
const desktopBridgeSource = ipcRenderer.sendSync(IPC_CHANNELS.PRELOAD_DESKTOP_BRIDGE);
if (typeof desktopBridgeSource !== "string" || !desktopBridgeSource) {
    const reason = typeof desktopBridgeSource === "object" && desktopBridgeSource && "error" in desktopBridgeSource
        ? String((desktopBridgeSource as { error: unknown }).error)
        : "empty desktop bridge response";
    throw new Error(`Failed to load dxbi-desktop.js: ${reason}`);
}
webFrame.executeJavaScript(
    (isMini ? "window.__veraMiniPlayer = true; " : "") +
    desktopBridgeSource +
    "\n//# sourceURL=dxbi-desktop.js\n",
);

contextBridge.exposeInMainWorld('StremioEnhancedAPI', stremioEnhancedAPI);

// Minimised or back (main.ts): the plugin reads the attribute when the event comes
ipcRenderer.on(IPC_CHANNELS.WINDOW_MINIMIZED, (_, minimised: boolean) => {
    document.documentElement.toggleAttribute("data-dx-minimised", minimised);
    window.dispatchEvent(new Event("dx-window-minimised"));
});

function parseRuntime(runtime: string | undefined): number | undefined {
    if (!runtime) return undefined;
    const match = runtime.match(/(\d+)/);
    return match ? parseInt(match[1]) * 60 : undefined;
}

// Apply user theme CSS as early as possible (before first paint) so there is no unstyled flash.
let themeReady: Promise<void> | null = null;
const ensureThemeApplied = (): Promise<void> => {
    if (!themeReady) {
        themeReady = applyUserTheme().catch((err) => { console.error(err); });
    }
    return themeReady;
};
window.addEventListener("DOMContentLoaded", () => {
    void ensureThemeApplied();
});

window.addEventListener("load", () => {
    Helpers.patchReactDom();
    initializeUserSettings();
    reloadServer();
    const themePromise = ensureThemeApplied();
    const pluginsPromise = loadEnabledPlugins().catch((err) => { console.error(err); });
    // Wait for both theme CSS and enabled plugins before revealing the window (main.ts)
    void Promise.allSettled([themePromise, pluginsPromise]).then(() => {
        requestAnimationFrame(() => requestAnimationFrame(() => ipcRenderer.send(IPC_CHANNELS.UI_READY)));
    });

    let isTransparencyEnabled = false;

    if (location.href.includes("#/settings"))
        checkSettings();

    window.addEventListener("hashchange", () => {
        if (isTransparencyEnabled) addTitleBar();
        checkSettings();
        externalPlayerTracker.onNavigate();
        checkExternalPlayer();
        // mpv lists the embedded subtitle and audio tracks itself
        if (!nativePlayer) {
            EmbeddedSubtitles.checkWatching();
            AudioTracks.checkWatching();
        }
    });

    // mpv or VLC: where it's at every second, and when it closes
    ipcRenderer.on(IPC_CHANNELS.EXTERNAL_PLAYER_POSITION, (_, status: ExternalPlayerStatus) => externalPlayerTracker.onStatus(status));
    ipcRenderer.on(IPC_CHANNELS.EXTERNAL_PLAYER_CLOSED, () => externalPlayerTracker.onClosed());

    // Auto update check
    if (!isMini && localStorage.getItem(STORAGE_KEYS.CHECK_UPDATES_ON_STARTUP) === "true") {
        // The whole app updates itself where it can (Windows installer, Linux AppImage); elsewhere the popup
        void ipcRenderer.invoke(IPC_CHANNELS.AUTO_UPDATE_AVAILABLE).then((avail) => {
            if (avail) ipcRenderer.send(IPC_CHANNELS.AUTO_UPDATE_CHECK, false);
            else updaterClient.checkForUpdates(false).catch(console.error);
        }).catch((err) => {
            console.warn("[AutoUpdate] availability check failed:", err);
            updaterClient.checkForUpdates(false).catch(console.error);
        });
    }

    // Discord RPC
    if (!isMini && localStorage.getItem(STORAGE_KEYS.DISCORD_RPC) === "true") {
        discordClient.start();
        discordTracker.init();
    }
    // Discord running and presence never chosen: offered once (it's off until someone turns it on)
    if (!isMini) offerDiscordPresence();
    // mpv or VLC playing: the status follows them. Listened to even while presence is off, so
    // switching it on mid-session works without a restart (each handler checks it's on)
    if (!isMini) {
        ipcRenderer.on(IPC_CHANNELS.EXTERNAL_PLAYER_POSITION, (_, { position, state }: { position: number, state: string }) => {
            if (localStorage.getItem(STORAGE_KEYS.DISCORD_RPC) !== "true") return;
            if (!discordTracker.lastPlayerState) return;

            const { metaDetails, seriesInfoDetails } = discordTracker.lastPlayerState;

            const now = Math.floor(Date.now() / 1000);
            const startTimestamp = now - Math.floor(position);
            const duration = parseRuntime(metaDetails.runtime);
            const endTimestamp = duration ? startTimestamp + duration : undefined;

            if (metaDetails.type === "series" && seriesInfoDetails) {
                const isKitsu = metaDetails.id.startsWith("kitsu:");
                const title = discordClient.title(metaDetails.name, seriesInfoDetails.season, seriesInfoDetails.episode, isKitsu);

                const ep = !isKitsu ? `S${seriesInfoDetails.season} E${seriesInfoDetails.episode}` : `E${seriesInfoDetails.episode}`;

                if (state === "playing") {
                    discordClient.setPlaying(title, `Watching ${ep}`, startTimestamp, endTimestamp, metaDetails.poster);
                } else if (state == "paused") {
                    discordClient.setPaused(title, `Paused in ${ep}`, metaDetails.poster);
                }

            } else if (metaDetails.type === "movie") {

                if (state === "playing") {
                    discordClient.setPlaying(metaDetails.name, 'Watching', startTimestamp, endTimestamp, metaDetails.poster);
                } else if (state == "paused") {
                    discordClient.setPaused(metaDetails.name, "Paused", metaDetails.poster);
                }
            }
        });

        ipcRenderer.on(IPC_CHANNELS.EXTERNAL_PLAYER_CLOSED, () => {
            if (localStorage.getItem(STORAGE_KEYS.DISCORD_RPC) !== "true") return;
            discordTracker._externalPlayerActive = false;
            discordTracker.lastPlayerState = null;
            discordTracker.handleNavigation();
            discordClient.setMainMenu("Home");
        });
    }

    // UI Hooks (Transparency)
    getTransparencyStatus().then((status) => {
        isTransparencyEnabled = status && !isMini; // the mini player has its own buttons
        if (isTransparencyEnabled && !addTitleBar()) {
            const observer = new MutationObserver(() => {
                if (addTitleBar()) observer.disconnect();
            });
            observer.observe(document.body, { childList: true, subtree: true });
        }
    }).catch(console.error);
});
