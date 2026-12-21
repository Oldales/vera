import { ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../../constants";

let availableCache: boolean | null = null;
let readyListenerWired = false;

function ensureReadyListener(): void {
    if (readyListenerWired) return;
    readyListenerWired = true;
    ipcRenderer.on(IPC_CHANNELS.DISCORD_READY, () => {
        window.dispatchEvent(new Event("dxbi-discord-ready"));
    });
}

export const discordClient = {
    available(): boolean {
        if (availableCache === null) {
            try {
                availableCache = Boolean(ipcRenderer.sendSync(IPC_CHANNELS.DISCORD_AVAILABLE));
            } catch {
                availableCache = false;
            }
        }
        return availableCache;
    },

    isRunning(): Promise<boolean> {
        return ipcRenderer.invoke(IPC_CHANNELS.DISCORD_RUNNING).then(Boolean).catch(() => false);
    },

    start(): void {
        ensureReadyListener();
        ipcRenderer.send(IPC_CHANNELS.DISCORD_START);
    },

    stop(): void {
        ipcRenderer.send(IPC_CHANNELS.DISCORD_STOP);
    },

    title(name: string, season?: number, episode?: number, kitsu = false): string {
        const ep = episode == null ? "" : kitsu || season == null ? ` E${episode}` : ` S${season} E${episode}`;
        const room = 128 - ep.length;
        return (name.length > room ? name.slice(0, room - 1).trimEnd() + "…" : name) + ep;
    },

    setPlaying(
        details: string,
        state: string,
        startTimestamp: number,
        endTimestamp: number | undefined,
        imageKey: string | undefined,
    ): void {
        ipcRenderer.send(IPC_CHANNELS.DISCORD_SET_PLAYING, details, state, startTimestamp, endTimestamp, imageKey);
    },

    setPaused(details: string, state: string, imageKey: string | undefined): void {
        ipcRenderer.send(IPC_CHANNELS.DISCORD_SET_PAUSED, details, state, imageKey);
    },

    setExploring(details: string, imageKey: string | undefined): void {
        ipcRenderer.send(IPC_CHANNELS.DISCORD_SET_EXPLORING, details, imageKey);
    },

    setMainMenu(menuName: string): void {
        ipcRenderer.send(IPC_CHANNELS.DISCORD_SET_MAIN_MENU, menuName);
    },
};
