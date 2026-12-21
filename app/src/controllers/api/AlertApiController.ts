import { type BrowserWindow, ipcMain } from 'electron';
import { ENHANCED_PLUGINS_API } from '../../constants';
import Helpers from '../../utils/Helpers';
import { assertTrustedIpcSender } from '../../utils/IpcSender';

export function setupPluginAlertAPI(
    getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null,
) {
    const senderOpts = { getMainWindow, allowMini: false };
    ipcMain.handle(ENHANCED_PLUGINS_API.SHOW_ALERT, async (event, alertType, title, message, buttons) => {
        assertTrustedIpcSender(event, senderOpts, ENHANCED_PLUGINS_API.SHOW_ALERT);
        const response = await Helpers.showAlert(alertType, title, message, buttons);
        return response;
    });
}
