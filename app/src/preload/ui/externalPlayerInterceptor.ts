import { STORAGE_KEYS } from '../../constants';
import { openAllowedStream } from '../api/externalPlayer';
import { type ExternalPlayer } from '../../interfaces/ExternalPlayerTypes';
import PlaybackState from '../../utils/PlaybackState';
import Helpers from '../../utils/Helpers';
import { getLogger } from '../../utils/logger';
import { urlForLog } from '../../utils/WebSecurity';
import { discordTracker } from '../ui/discordTracker';
import { canOpenExternalPlayer } from './externalPlayerGuard';

const logger = getLogger("ExternalPlayerInterceptor");

let isLaunching = false;
let lastLaunchTime = 0;
const LAUNCH_COOLDOWN = 3000;

export function checkExternalPlayer(): void {
    if (isLaunching) return;
    if (Date.now() - lastLaunchTime < LAUNCH_COOLDOWN) return;
    
    const externalPlayer = localStorage.getItem(STORAGE_KEYS.EXTERNAL_PLAYER);
    
    if (!externalPlayer || externalPlayer === 'disabled') return;
    if (!location.href.includes('#/player')) return;
    
    launchExternal(externalPlayer as ExternalPlayer);
}

async function launchExternal(player: ExternalPlayer): Promise<void> {
    isLaunching = true;
    lastLaunchTime = Date.now();
    const hash = location.hash;
    try {
        logger.info(`External player interceptor triggered for ${player}`);

        const playerState = await PlaybackState.getPlayerState();
        if (!playerState?.stream?.content?.url) {
            logger.error("Could not retrieve stream URL for external player.");
            Helpers.createToast("extPlayerError", "External Player", "Could not get stream URL.", "fail");
            return;
        }

        const streamUrl = playerState.stream.content.url;

        // Refused: Stremio's own player stays open, where the plugin's checks have the say
        if (!await canOpenExternalPlayer(streamUrl, hash)) {
            logger.warn(`Not opening ${player}: this viewer or title isn't allowed outside Vera.`);
            Helpers.createToast("extPlayerError", "External Player", "This can't be opened in an external player here.", "fail");
            return;
        }
        if (location.hash !== hash) return; // moved on while it was being checked

        logger.info(`Launching ${player} with a stream from ${urlForLog(streamUrl)}`);

        discordTracker.lastPlayerState = playerState;  
        discordTracker._externalPlayerActive = true;  
        
        // Navigate back before launching to prevent the built-in player from loading
        history.back();

        const result = await openAllowedStream(player, streamUrl, hash);
        
        if (result.success) {
            Helpers.createToast("extPlayerLaunch", "External Player", `Opening stream in ${player.toUpperCase()}...`, "success");
        } else {
            discordTracker._externalPlayerActive = false;
            Helpers.createToast("extPlayerError", "External Player", result.error ?? "Failed to launch player.", "fail");
        }    
    } finally {
        isLaunching = false;
        // another video opened meanwhile: its own check was skipped because of this one
        if (location.hash !== hash && location.hash.startsWith('#/player')) {
            lastLaunchTime = 0;
            checkExternalPlayer();
        }
    }
}
