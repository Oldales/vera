import { ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../../constants';
import { type ExternalPlayer } from '../../interfaces/ExternalPlayerTypes';
import { canOpenExternalPlayer } from '../ui/externalPlayerGuard';
import { externalPlayerTracker } from '../ui/externalPlayerTracker';

const REFUSED = "This can't be opened in an external player here.";

/**
 * Opens the stream and keeps its place. For a stream canOpenExternalPlayer() has just allowed. Finding its place takes a
 * moment, in which 18+ can be switched off or a Kids viewer chosen, so it's asked once more right before the launch.
 */
export async function openAllowedStream(player: ExternalPlayer | 'iina', streamUrl: string, hash: string): Promise<{ success: boolean; error?: string }> {
    const { found, options } = player === 'iina'
        ? { found: null, options: {} }
        : await externalPlayerTracker.prepare(streamUrl);
    let tracked = false;
    try {
        if (!await canOpenExternalPlayer(streamUrl, hash)) return { success: false, error: REFUSED };
        const result = await ipcRenderer.invoke(IPC_CHANNELS.LAUNCH_EXTERNAL_PLAYER, player, streamUrl, options) as { success: boolean; error?: string; tracked?: boolean };
        tracked = result.success && !!result.tracked && !!found;
        if (tracked && found) externalPlayerTracker.start(found);
        return { success: result.success, error: result.error };
    } finally {
        if (found && !tracked) externalPlayerTracker.drop(found);
    }
}

export const externalPlayerAPI = {
    // dx.bi's own External player setting and Stremio's "Play in external player" (in the plugin) both
    // open streams here, so both keep their progress. Custom player paths are owned exclusively by
    // the main process (set via native file dialog), never accepted from renderer calls.
    launchExternalPlayer: async (player: ExternalPlayer | 'iina', streamUrl: string): Promise<{ success: boolean; error?: string }> => {
        // (read before anything is awaited: the page goes back from the player right before it calls this)
        const hash = location.hash;
        if (!await canOpenExternalPlayer(streamUrl, hash)) return { success: false, error: REFUSED };
        return openAllowedStream(player, streamUrl, hash);
    },
    getExternalPlayerPaths: (): Promise<{ vlc: string | null; mpv: string | null; iina: string | null; custom?: { vlc?: string; mpv?: string } }> => {
        return ipcRenderer.invoke(IPC_CHANNELS.GET_EXTERNAL_PLAYER_PATHS);
    },
};
