import { type BrowserWindow, ipcMain } from "electron";
import { IPC_CHANNELS } from "../constants";
import logger from "../utils/logger";
import Updater from "../core/Updater";
import { pendingWhatsNew, whatsNewShown } from "../core/WhatsNew";
import { assertTrustedIpcSender, isTrustedIpcSender } from "../utils/IpcSender";

export function setupUpdater(
    getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null,
) {
    const senderOpts = { getMainWindow, allowMini: false };

    ipcMain.on(IPC_CHANNELS.UPDATE_CHECK_STARTUP, async (event, checkForUpdatesOnStartup: string) => {
        if (!isTrustedIpcSender(event, senderOpts)) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.UPDATE_CHECK_STARTUP}.`);
            return;
        }
        logger.info(`Checking for updates on startup: ${checkForUpdatesOnStartup === "true" ? "enabled" : "disabled"}.`);
        if (checkForUpdatesOnStartup === "true") {
            await Updater.checkForUpdates(false, event.sender);
        }
    });

    ipcMain.on(IPC_CHANNELS.UPDATE_CHECK_USER, async (event) => {
        if (!isTrustedIpcSender(event, senderOpts)) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.UPDATE_CHECK_USER}.`);
            return;
        }
        logger.info("Checking for updates on user request.");
        await Updater.checkForUpdates(true, event.sender);
    });

    ipcMain.handle(IPC_CHANNELS.UPDATE_FETCH_LATEST, (event) => {
        assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.UPDATE_FETCH_LATEST);
        return Updater.fetchLatestReleaseMain();
    });

    ipcMain.handle(IPC_CHANNELS.UPDATE_DOWNLOAD_ASSET, async (event) => {
        assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.UPDATE_DOWNLOAD_ASSET);
        const verified = await Updater.downloadVerifiedLatestReleaseMain();
        return verified.filePath;
    });

    ipcMain.handle(IPC_CHANNELS.WHATS_NEW_PENDING, (event) => {
        assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.WHATS_NEW_PENDING);
        return pendingWhatsNew();
    });

    ipcMain.handle(IPC_CHANNELS.WHATS_NEW_SHOWN, (event) => {
        assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.WHATS_NEW_SHOWN);
        whatsNewShown();
    });
}
