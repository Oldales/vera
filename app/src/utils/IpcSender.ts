import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { URLS } from "../constants";

export const APP_ORIGIN = new URL(URLS.STREMIO_WEB).origin;

export interface IpcSenderFrameLike {
    parent?: unknown;
    url?: string;
}

export interface IpcEventLike {
    sender?: unknown;
    senderFrame?: IpcSenderFrameLike | null;
}

export interface TrustedIpcSenderOptions {
    getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null;
    getMiniWindow?: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null;
    allowMini?: boolean;
    appOrigin?: string;
}

/**
 * Verifies that an IPC event came from the trusted top-level frame of Vera's main window
 * (or, when explicitly opted in for read-only bootstrap channels, the MiniPlayer window)
 * on Vera's app origin — never from an embedded iframe or an untrusted origin.
 */
export function isTrustedIpcSender(
    event: IpcEventLike | IpcMainEvent | IpcMainInvokeEvent | null | undefined,
    options: TrustedIpcSenderOptions,
): boolean {
    if (!event || !event.sender || !event.senderFrame) return false;
    const frame = event.senderFrame;
    if (frame.parent !== null) return false;

    const expectedOrigin = options.appOrigin ?? APP_ORIGIN;
    let frameOrigin = "";
    try {
        frameOrigin = new URL(String(frame.url || "")).origin;
    } catch {
        return false;
    }
    if (frameOrigin !== expectedOrigin) return false;

    const main = options.getMainWindow();
    if (main && !main.isDestroyed() && event.sender === main.webContents) {
        return true;
    }

    if (options.allowMini && options.getMiniWindow) {
        const mini = options.getMiniWindow();
        if (mini && !mini.isDestroyed() && event.sender === mini.webContents) {
            return true;
        }
    }

    return false;
}

export function assertTrustedIpcSender(
    event: IpcEventLike | IpcMainEvent | IpcMainInvokeEvent | null | undefined,
    options: TrustedIpcSenderOptions,
    channel?: string,
): void {
    if (!isTrustedIpcSender(event, options)) {
        const suffix = channel ? ` on ${channel}` : "";
        throw new Error(`Untrusted IPC sender${suffix}.`);
    }
}
