import { isSafeMediaUrl } from "./WebSecurity";

// Strict allowlist of mpv commands the renderer / Stremio web player may invoke.
// Dangerous commands (run, subprocess, load-script, load-config-file, screenshot-to-file,
// screenshot, dump-cache, write-watch-later-config, quit-watch-later, apply-profile,
// enable-section, set, set_property, etc.) are excluded and rejected.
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
    "script-message",
    "keypress",
    "keydown",
    "keyup",
    "frame-step",
    "frame-back-step",
    "revert-seek",
]);

// Strict allowlist of playback, video, audio, subtitle, and network properties the renderer may set.
// File, script, logging, screenshot, IPC, and command properties (script, scripts, script-opts,
// screenshot-directory, watch-later-directory, log-file, dump-stats, input-ipc-server,
// ytdl-raw-options, config-dir, vo, osc, input-default-bindings, input-vo-keyboard, etc.) are blocked.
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
    "sub-codepage", "sub-gauss", "sub-gray", "sub-auto", "slang", "alang", "vlang",
    // Stream / network playback options
    "http-header-fields", "user-agent", "referrer", "tls-verify", "force-media-title",
    "demuxer-max-bytes", "demuxer-max-back-bytes", "demuxer-readahead-secs",
    "cache", "cache-secs", "network-timeout",
]);

const ALLOWED_LOADFILE_FLAGS = new Set([
    "replace", "append", "append-play", "insert-next", "insert-next-play", "insert-at", "insert-at-play",
]);

const ALLOWED_LOADFILE_OPTIONS = new Set([
    "start", "http-header-fields", "user-agent", "referrer", "tls-verify", "force-media-title",
    "pause", "volume", "speed", "sid", "aid", "vid", "sub-delay", "audio-delay", "hwdec",
    "sub-visibility", "sub-scale", "sub-pos", "sub-font", "sub-font-size",
    "sub-color", "sub-border-color", "sub-back-color",
]);

const ALLOWED_TRACK_ADD_FLAGS = new Set(["select", "auto", "cached"]);

// Block ffmpeg filter expressions capable of reading/writing arbitrary files or loading plugins
const UNSAFE_FILTER_RE = /(?:^|[,;\s\[])(?:a?movie|subtitles|ass|a?sendcmd|a?zmq|frei0r|ladspa|lv2|vapoursynth|openclsrc)\s*=/i;
const MPV_PROP_NAME_RE = /^[a-z0-9][a-z0-9_/-]{0,63}$/i;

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

function isSafeFilterArg(value: unknown): boolean {
    if (typeof value !== "string") return true;
    return !hasNulOrControl(value, false) && !UNSAFE_FILTER_RE.test(value);
}

function isSafeLoadfileOptions(options: unknown): boolean {
    if (options === undefined || options === null || options === "") return true;
    if (typeof options === "string") {
        if (hasNulOrControl(options, false)) return false;
        const parts = options.split(",").map((p) => p.trim()).filter(Boolean);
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
    if ((name === "af" || name === "vf") && !isSafeFilterArg(value)) return null;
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
    } else if (cmd === "cycle" || cmd === "change-list") {
        if (args.length < 2 || typeof args[1] !== "string" || !ALLOWED_MPV_PROPS.has(args[1])) return null;
    } else if (cmd === "vf" || cmd === "af") {
        for (let i = 1; i < args.length; i++) {
            if (!isSafeFilterArg(args[i])) return null;
        }
    }

    return args;
}

export function validateMpvObserveProp(name: unknown): string | null {
    if (typeof name !== "string" || !MPV_PROP_NAME_RE.test(name)) return null;
    return name;
}
