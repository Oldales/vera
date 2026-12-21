import { type BrowserWindow, ipcMain } from 'electron';
import { IPC_CHANNELS } from "../constants";
import logger from "../utils/logger";
import { writeFileSync, unlinkSync } from 'fs';
import Helpers from '../utils/Helpers';
import { assertTrustedIpcSender, isTrustedIpcSender } from '../utils/IpcSender';

export interface TransparencySenderOptions {
    getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null;
    getMiniWindow?: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null;
}

// windowIsTransparent: how the window was actually created. The page asks this to decide whether to
// draw its own title bar; asking the flag file instead gave two title bars (the native frame plus the
// page's) whenever the file changed after the window was made, e.g. by the first launch's import.
export function setupWindowTransparency(
    transparencyFlagPath: string,
    windowIsTransparent: boolean,
    senderOptions: TransparencySenderOptions,
) {
    const mainOnlyOpts = { ...senderOptions, allowMini: false };
    const allowMiniOpts = { ...senderOptions, allowMini: true };

    ipcMain.on(IPC_CHANNELS.SET_TRANSPARENCY, (event, enabled: boolean) => {
        if (!isTrustedIpcSender(event, mainOnlyOpts)) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.SET_TRANSPARENCY}.`);
            return;
        }
        if (enabled) {
            logger.info("Enabled window transparency");
            writeFileSync(transparencyFlagPath, "1");
        } else {
            logger.info("Disabled window transparency");
            try {
                unlinkSync(transparencyFlagPath);
            } catch {
                // File may not exist, ignore
            }
        }
        
        Helpers.showAlert("info", "Transparency setting changed", "Please restart the app to apply the changes.", ["OK"]);
    });
    
    ipcMain.handle(IPC_CHANNELS.GET_TRANSPARENCY_STATUS, (event) => {
        assertTrustedIpcSender(event, allowMiniOpts, IPC_CHANNELS.GET_TRANSPARENCY_STATUS);
        return windowIsTransparent;
    });
}
