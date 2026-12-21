import { ipcMain } from 'electron';
import { IPC_CHANNELS } from "../constants";
import logger from "../utils/logger";
import Updater from '../core/Updater';

export function setupUpdater() {
    ipcMain.on(IPC_CHANNELS.UPDATE_CHECK_STARTUP, async (event, checkForUpdatesOnStartup: string) => {
        logger.info(`Checking for updates on startup: ${checkForUpdatesOnStartup === "true" ? "enabled" : "disabled"}.`);
        if (checkForUpdatesOnStartup === "true") {
            await Updater.checkForUpdates(false, event.sender);
        }
    });

    ipcMain.on(IPC_CHANNELS.UPDATE_CHECK_USER, async (event) => {
        logger.info("Checking for updates on user request.");
        await Updater.checkForUpdates(true, event.sender);
    });

    ipcMain.handle(IPC_CHANNELS.UPDATE_FETCH_LATEST, () => Updater.fetchLatestReleaseMain());
    ipcMain.handle(IPC_CHANNELS.UPDATE_DOWNLOAD_ASSET, (_, assetUrl: string, assetName: string, checksumAssetUrl?: string) =>
        Updater.downloadVerifiedReleaseAssetMain(assetUrl, assetName, checksumAssetUrl)
    );
}
