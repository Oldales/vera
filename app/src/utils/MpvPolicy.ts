import { isSafeMediaUrl } from "./WebSecurity";

// Strict allowlist of mpv commands the renderer / Stremio web player may invoke.
// Dangerous commands (run, subprocess, load-script, load-config-file, screenshot-to-file,
// screenshot, dump-cache, write-watch-later-config, quit-watch-later, apply-profile,
// enable-section, set, set_property, etc.) are excluded and rejected. So are script-message and the key
// commands: script-message reaches mpv's built-in console, where a key press then runs the typed text
// as any command at all, "run" included.
export const ALLOWED_MPV_COMMANDS = new Set([
    "loadfile",
    "stop",
    "seek",
    "sub-add",
    "sub-remove",
    "sub-reload",
    "audio-add",
    "audio-remove",
    "audio-reload",
    "cycle",
    "playlist-clear",
    "playlist-play-index",
    "playlist-next",
    "playlist-prev",
    "playlist-remove",
    "show-text",
    "vf",
    "af",
    "change-list",
    "frame-step",
    "frame-back-step",
    "revert-seek",
]);

// Strict allowlist of playback, video, audio, subtitle, and network properties the renderer may set.
// File, script, logging, screenshot, IPC, and command properties (script, scripts, script-opts,
// screenshot-directory, watch-later-directory, log-file, dump-stats, input-ipc-server,
// ytdl-raw-options, config-dir, vo, osc, input-default-bindings, input-vo-keyboard, etc.) are blocked.
// So are tls-verify (it turns certificate checks off) and sub-auto (it makes mpv look through folders).
export const ALLOWED_MPV_PROPS = new Set([
    // Playback & transport
    "pause", "time-pos", "percent-pos", "speed", "volume", "mute",
    "aid", "sid", "vid", "secondary-sid",
    "ab-loop-a", "ab-loop-b", "loop-file", "loop-playlist", "keep-open",
    "audio-delay", "sub-delay",
    "audio-device", "audio-channels", "audio-spdif", "audio-exclusive", "audio-pitch-correction",
    "af", "vf",
    // Video & display
    "hwdec", "deinterlace", "video-aspect-override", "video-rotate",
    "video-zoom", "video-crop", "video-pan-x", "video-pan-y", "video-align-x", "video-align-y",
    "panscan", "brightness", "contrast", "saturation", "gamma", "hue",
    "target-peak", "tone-mapping", "hdr-compute-peak", "icc-profile-auto",
    "interpolation", "tscale", "scale", "cscale", "dscale",
    "correct-downscaling", "sigmoid-upscaling", "deband", "dither-depth", "video-sync", "framedrop",
    // Subtitles
    "sub-visibility", "secondary-sub-visibility", "sub-scale", "sub-pos",
    "sub-font", "sub-font-size", "sub-color", "sub-border-color", "sub-back-color",
    "sub-border-size", "sub-border-style", "sub-shadow-offset", "sub-shadow-color",
    "sub-bold", "sub-italic", "sub-blur", "sub-margin-x", "sub-margin-y",
    "sub-align-x", "sub-align-y", "sub-ass-override", "sub-ass-force-margins",
    "sub-ass-style-overrides", "sub-fix-timing", "sub-use-margins",
    "sub-codepage", "sub-gauss", "sub-gray", "slang", "alang", "vlang",
    // Stream / network playback options
    "http-header-fields", "user-agent", "referrer", "force-media-title",
    "demuxer-max-bytes", "demuxer-max-back-bytes", "demuxer-readahead-secs",
    "cache", "cache-secs", "network-timeout",
]);

const ALLOWED_LOADFILE_FLAGS = new Set([
    "replace", "append", "append-play", "insert-next", "insert-next-play", "insert-at", "insert-at-play",
]);

const ALLOWED_LOADFILE_OPTIONS = new Set([
    "start", "http-header-fields", "user-agent", "referrer", "force-media-title",
    "pause", "volume", "speed", "sid", "aid", "vid", "sub-delay", "audio-delay", "hwdec",
    "sub-visibility", "sub-scale", "sub-pos", "sub-font", "sub-font-size",
    "sub-color", "sub-border-color", "sub-back-color",
]);

const ALLOWED_TRACK_ADD_FLAGS = new Set(["select", "auto", "cached"]);

// The only filters af / vf may name. None of them opens a file, a socket or a plugin, or sends commands to
// other filters. Vera's own sound modes use lowshelf, equalizer, acompressor and alimiter.
const ALLOWED_FILTERS = new Set([
    "lowshelf", "highshelf", "equalizer", "bass", "treble", "highpass", "lowpass",
    "acompressor", "alimiter", "agate", "dynaudnorm", "speechnorm", "dialoguenhance", "volume", "pan", "atempo",
    "yadif", "bwdif", "crop", "scale", "hflip", "vflip",
]);
// name or name=options. No quotes, escapes, brackets, semicolons, % or slashes: nothing that could make
// mpv or ffmpeg split the text differently from here, and no way to write a path
const FILTER_RE = /^([a-z0-9_]+)(?:=([\w.:+\-*|= ]*))?$/;
const FILE_OPTION_RE = /(?:^|:)\s*\w*file\w*\s*=/i;
const LIST_OPERATIONS = new Set(["set", "add", "append", "pre", "toggle", "remove", "clr"]);

// The only properties the page may watch: what Stremio's own player (ShellVideo) and preload/mpvShell.ts ask
// for. mpv can report far more: its options (options/*, with the headers and keys in them), working-directory,
// the clipboard, the playlist and the file it opened. "path" is left out too: MpvShell reports the link the
// page itself asked for instead (startedFile there).
export const ALLOWED_MPV_OBSERVE_PROPS = new Set([
    "time-pos", "duration", "percent-pos", "pause", "seeking", "eof-reached", "speed", "volume", "mute",
    "paused-for-cache", "cache-buffering-state", "demuxer-cache-time", "demuxer-cache-duration",
    "track-list", "track-list/count", "chapter-list", "aid", "vid", "sid", "secondary-sid",
    "audio-delay", "sub-delay", "sub-scale", "sub-pos", "sub-bold", "sub-visibility",
    "video-params", "hwdec-current", "frame-drop-count", "mpv-version", "ffmpeg-version",
]);
// One field of one track. Not external-filename: that's the link of an added subtitle or sound file.
const TRACK_FIELD_RE = /^track-list\/\d{1,3}\/(?:id|type|src-id|title|lang|default|forced|selected|external|codec|image|albumart)$/;

function hasNulOrControl(value: unknown, allowNewlines = false): boolean {
    if (typeof value === "string") {
        return allowNewlines
            ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
            : /[\u0000-\u001f\u007f]/.test(value);
    }
    if (Array.isArray(value)) {
        return value.some((item) => hasNulOrControl(item, allowNewlines));
    }
    if (value && typeof value === "object") {
        return Object.entries(value as Record<string, unknown>).some(
            ([k, v]) => hasNulOrControl(k, false) || hasNulOrControl(v, allowNewlines),
        );
    }
    return false;
}

/**
 * A filter chain made only of allowed filters: "", "a=x:y,b" or Vera's own "lavfi=[a=x:y,b]". lavfi itself is
 * not an allowed filter, only that one wrapper is. mpv also takes lists of { name, params } here: Vera never
 * sends those, so anything but text is refused.
 */
function isSafeFilterChain(value: unknown): value is string {
    if (typeof value !== "string" || hasNulOrControl(value, false)) return false;
    if (value === "") return true;
    const wrapped = /^lavfi=\[([^\[\]]*)\]$/.exec(value);
    return (wrapped ? wrapped[1] : value).split(",").every((part) => {
        const filter = FILTER_RE.exec(part);
        return !!filter && ALLOWED_FILTERS.has(filter[1]) && !FILE_OPTION_RE.test(filter[2] || "");
    });
}

function isPlainValue(value: unknown): boolean {
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function isSafeLoadfileOptions(options: unknown): boolean {
    if (options === undefined || options === null || options === "") return true;
    if (typeof options === "string") {
        if (hasNulOrControl(options, false)) return false;
        // (mpv starts a new option at ":" as well as at ",")
        const parts = options.split(/[,:]/).map((p) => p.trim()).filter(Boolean);
        for (const part of parts) {
            const eq = part.indexOf("=");
            if (eq <= 0) return false;
            const key = part.slice(0, eq).trim();
            if (!ALLOWED_LOADFILE_OPTIONS.has(key)) return false;
        }
        return true;
    }
    if (typeof options === "object" && !Array.isArray(options)) {
        for (const [k, v] of Object.entries(options as Record<string, unknown>)) {
            if (!ALLOWED_LOADFILE_OPTIONS.has(k)) return false;
            if (hasNulOrControl(v, false)) return false;
        }
        return true;
    }
    return false;
}

export function validateMpvSetProp(name: unknown, value: unknown): { name: string; value: unknown } | null {
    if (typeof name !== "string" || !ALLOWED_MPV_PROPS.has(name)) return null;
    if (hasNulOrControl(value, false)) return null;
    if ((name === "af" || name === "vf") && !isSafeFilterChain(value)) return null;
    return { name, value };
}

export function validateMpvCommand(raw: unknown): unknown[] | null {
    const args = Array.isArray(raw) ? raw : [raw];
    if (args.length === 0 || typeof args[0] !== "string") return null;
    const cmd = args[0];
    if (!ALLOWED_MPV_COMMANDS.has(cmd)) return null;
    if (args.length > 16) return null;
    if (hasNulOrControl(args, cmd === "show-text")) return null;

    if (cmd === "loadfile") {
        if (args.length < 2 || args.length > 5) return null;
        if (!isSafeMediaUrl(args[1])) return null;
        if (args.length >= 3 && (typeof args[2] !== "string" || !ALLOWED_LOADFILE_FLAGS.has(args[2]))) return null;
        if (args.length === 4) {
            const fourth = args[3];
            const isIndex = (typeof fourth === "number" && Number.isInteger(fourth))
                || (typeof fourth === "string" && /^-?\d+$/.test(fourth));
            if (!isIndex && !isSafeLoadfileOptions(fourth)) return null;
        } else if (args.length === 5) {
            const fourth = args[3];
            const isIndex = (typeof fourth === "number" && Number.isInteger(fourth))
                || (typeof fourth === "string" && /^-?\d+$/.test(fourth));
            if (!isIndex || !isSafeLoadfileOptions(args[4])) return null;
        }
    } else if (cmd === "sub-add" || cmd === "audio-add") {
        if (args.length < 2 || args.length > 5) return null;
        if (!isSafeMediaUrl(args[1])) return null;
        if (args.length >= 3 && args[2] !== undefined && (typeof args[2] !== "string" || !ALLOWED_TRACK_ADD_FLAGS.has(args[2]))) {
            return null;
        }
        // title and language
        if (!args.slice(3).every((arg) => arg === undefined || isPlainValue(arg))) return null;
    } else if (cmd === "cycle") {
        const [, name, step] = args;
        if (args.length > 3 || typeof name !== "string" || !ALLOWED_MPV_PROPS.has(name)) return null;
        if (name === "af" || name === "vf") return null;
        if (step !== undefined && !/^(?:up|down|-?\d+(?:\.\d+)?)$/.test(String(step))) return null;
    } else if (cmd === "change-list") {
        const [, name, operation, value] = args;
        if (args.length > 4 || typeof name !== "string" || !ALLOWED_MPV_PROPS.has(name)) return null;
        if (typeof operation !== "string" || !LIST_OPERATIONS.has(operation)) return null;
        if (name === "af" || name === "vf" ? value !== undefined && !isSafeFilterChain(value) : value !== undefined && !isPlainValue(value)) return null;
    } else if (cmd === "vf" || cmd === "af") {
        // af <operation> <chain>, or just the chain
        const rest = args.length > 1 && typeof args[1] === "string" && LIST_OPERATIONS.has(args[1]) ? args.slice(2) : args.slice(1);
        if (rest.length > 1 || !rest.every(isSafeFilterChain)) return null;
    } else if (!args.every(isPlainValue)) {
        return null;
    }

    return args;
}

export function validateMpvObserveProp(name: unknown): string | null {
    if (typeof name !== "string") return null;
    return ALLOWED_MPV_OBSERVE_PROPS.has(name) || TRACK_FIELD_RE.test(name) ? name : null;
}
