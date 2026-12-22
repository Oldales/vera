import { ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../../constants";

/** "What's new" after an update (core/WhatsNew.ts), for the plugin, which draws it */
export const whatsNewAPI = {
    whatsNew: {
        pending: (): Promise<{ version: string; notes: string } | null> => ipcRenderer.invoke(IPC_CHANNELS.WHATS_NEW_PENDING),
        shown: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.WHATS_NEW_SHOWN),
    },
};
