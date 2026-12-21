import { settingsBuilder } from "./settingsBuilder";
import Helpers from "../../../utils/Helpers";
import logger from "../../../utils/logger";
import { getDefaultThemeTemplate } from "../../../components/default-theme/defaultTheme";
import { getAboutCategoryTemplate } from "../../../components/about-category/aboutCategory";
import { STORAGE_KEYS, SELECTORS } from "../../../constants";
import { getThemeIcon, getPluginIcon, getAboutIcon } from "../../../utils/icons";
import { getTransparencyStatus } from "../titleBar";
import { setupBrowseModsButton, browseMods } from "../mod/modBrowser";
import { modClient } from "../../api/modClient";
import { updaterClient } from "../../api/updaterClient";
import {
    setupCheckUpdatesButton,
    setupCheckUpdatesOnStartupToggle,
    setupDiscordRpcToggle,
    setupTransparencyToggle,
    setupGpuDropdown,
    setupExternalPlayerDropdown,
    setupExternalPlayerPathInputs,
    setupMpvPlayerToggle,
    setupCacheFolder
} from "./settingsToggles";
import { type ExternalPlayer } from "../../../interfaces/ExternalPlayerTypes";
import { modController } from "../mod/modController";
import { gpuRendererAPI } from "../../api/gpuRenderer";
import { externalPlayerAPI } from "../../api/externalPlayer";
import * as newSettings from "./newSettings";

function writeAbout(): void {
    Helpers.waitForElm(SELECTORS.ABOUT_CATEGORY).then(async () => {
        const isTransparencyEnabled = await getTransparencyStatus();
        const currentVersion = updaterClient.getCurrentVersion();
        const checkForUpdatesOnStartup = localStorage.getItem(STORAGE_KEYS.CHECK_UPDATES_ON_STARTUP) === "true";
        const discordRpc = localStorage.getItem(STORAGE_KEYS.DISCORD_RPC) === "true";
        const currentAngle = await gpuRendererAPI.getGpuRenderer();
        const currentExternalPlayer = (localStorage.getItem(STORAGE_KEYS.EXTERNAL_PLAYER) ?? 'disabled') as ExternalPlayer;
        const playerPaths = await externalPlayerAPI.getExternalPlayerPaths().catch(() => null);
        const vlcCustomPath = playerPaths?.custom?.vlc ?? '';
        const mpvCustomPath = playerPaths?.custom?.mpv ?? '';

        const aboutCategory = document.querySelector(SELECTORS.ABOUT_CATEGORY);
        if (aboutCategory) {
            aboutCategory.innerHTML += getAboutCategoryTemplate(
                currentVersion, checkForUpdatesOnStartup, discordRpc, isTransparencyEnabled, currentAngle, currentExternalPlayer, vlcCustomPath, mpvCustomPath
            );
        }
    }).catch(err => logger.error("Failed to write about section: " + err));
}

// The dx.bi section is built once per visit to Settings. (This used to look for a link the nav
// doesn't have, so any hashchange on Settings, like the one Discord presence sent when it
// connected, built the section again and listed every plugin twice.)
let building = false;

let newLayoutWatch: MutationObserver | null = null;

export function checkSettings() {
    if (!location.href.includes("#/settings")) {
        building = false;
        newLayoutWatch?.disconnect();
        newLayoutWatch = null;
        newSettings.leave();
        return;
    }
    // Stremio's redesigned Settings (Nov 2026): dx.bi gets its own menu group and pages
    if (newSettings.isNewLayout()) {
        ensureNewLayout();
        return;
    }
    if (building || document.getElementById("enhanced")) return;
    building = true;
    // The page may not be drawn yet: once it is, use whichever layout Stremio shows
    Helpers.waitForElm('#app [class*="settings-content"] [class*="pane-"], [class^="sections-container-"]').then(() => {
        if (newSettings.isNewLayout()) { building = false; ensureNewLayout(); return; }
        buildOldLayout();
    }, () => { building = false; });
}

function ensureNewLayout(): void {
    newSettings.ensure(fillSections);
    // Stremio re-renders its menu and pane as you move between its pages: put dx.bi back each time
    if (!newLayoutWatch) {
        const content = document.querySelector('#app [class*="settings-content"]');
        if (!content) return;
        let queued = false;
        newLayoutWatch = new MutationObserver(() => {
            if (queued) return;
            queued = true;
            requestAnimationFrame(() => { queued = false; if (location.href.includes("#/settings") && newSettings.isNewLayout()) newSettings.ensure(fillSections); });
        });
        // (class changes too: Stremio re-marks its fallback page as selected after each navigation)
        newLayoutWatch.observe(content, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    }
}

function buildOldLayout(): void {
    Helpers.waitForElm("#enhanced").then(() => { building = false; }, () => { building = false; });

    logger.info("Adding 'Vera' sections...");
    settingsBuilder.addSection("enhanced", "Vera");
    settingsBuilder.addCategory("Themes", "enhanced", getThemeIcon());
    settingsBuilder.addCategory("Plugins", "enhanced", getPluginIcon());
    settingsBuilder.addCategory("About", "enhanced", getAboutIcon());
    fillSections();
}

/** Themes, Plugins and About contents (the same for both layouts; they find their category by #enhanced > div:nth-child). */
function fillSections(): void {
    const themesPromise = modClient.listThemes();
    const pluginsPromise = modClient.listPlugins();

    // In the redesigned Settings, the community marketplace is right where people add things
    if (newSettings.isNewLayout()) {
        settingsBuilder.addButton("Browse community themes", "browseThemesBtn", SELECTORS.THEMES_CATEGORY);
        settingsBuilder.addButton("Browse community plugins", "browsePluginsBtn", SELECTORS.PLUGINS_CATEGORY);
        for (const id of ["browseThemesBtn", "browsePluginsBtn"]) {
            Helpers.waitForElm(`#${id}`).then((b) => b.addEventListener("click", () => { browseMods(); })).catch(() => { /* page left */ });
        }
    }
    settingsBuilder.addButton("Open Themes Folder", "openthemesfolderBtn", SELECTORS.THEMES_CATEGORY);
    settingsBuilder.addButton("Open Plugins Folder", "openpluginsfolderBtn", SELECTORS.PLUGINS_CATEGORY);
    
    writeAbout();
    setupBrowseModsButton();
    setupCheckUpdatesButton();
    setupCheckUpdatesOnStartupToggle();
    setupDiscordRpcToggle();
    setupTransparencyToggle();
    setupMpvPlayerToggle();
    setupCacheFolder();

    if(process.platform != "darwin") setupGpuDropdown();
    setupExternalPlayerDropdown();
    setupExternalPlayerPathInputs();

    Helpers.waitForElm(SELECTORS.THEMES_CATEGORY).then(async () => {
        const isCurrentThemeDefault = localStorage.getItem(STORAGE_KEYS.CURRENT_THEME) === "Default";
        // under the Themes heading (it sat above it, as an unexplained "Default · Applied" row)
        const themes = document.querySelector(SELECTORS.THEMES_CATEGORY);
        const heading = themes?.querySelector('[class*="heading"]');
        if (heading) heading.insertAdjacentHTML("afterend", getDefaultThemeTemplate(isCurrentThemeDefault));
        else themes?.insertAdjacentHTML("afterbegin", getDefaultThemeTemplate(isCurrentThemeDefault));
        
        const themesList = await themesPromise;
        themesList.forEach(({ fileName, meta }) => {
            if (meta && meta.name.toLowerCase() !== "default") {
                settingsBuilder.addItem("theme", fileName, { ...meta });
            }
        });
    }).catch(err => logger.error("Failed to setup themes: " + err));
    
    pluginsPromise.then((pluginsList) => {
        pluginsList.forEach(({ fileName, meta }) => {
            if (meta) {
                settingsBuilder.addItem("plugin", fileName, { ...meta });
            }
        });
    }).catch(err => logger.error("Failed to setup plugins: " + err));
    
    modController.bindTogglePluginListener();
    if (!newSettings.isNewLayout()) modController.scrollListener(); // old layout's scrolling nav only
    modController.bindPluginOptionsListeners();
    modController.bindFolderButtons();
}