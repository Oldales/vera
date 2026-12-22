import { app } from "electron";
import { chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { getLogger } from "./logger";

// mpv's own log, for problem reports: why a stream "failed to load" is only written there. It has whole stream
// links and headers in it (mpv never logs less than that to a file, whatever --msg-level says), so only this
// user can read it, it's deleted as soon as mpv closes, and only the cleaned-up end of it goes any further.

const logger = getLogger("MpvLog");
/** The cleaned-up end of the log of an mpv that has closed: a crash can still be reported */
let lastTail = "";

const mpvLogPath = () => join(app.getPath("userData"), "mpv.log");

/** Makes the log mpv is about to write to, and says where it is */
export function openMpvLog(): string {
    const file = mpvLogPath();
    writeFileSync(file, "", { mode: 0o600 });
    chmodSync(file, 0o600); // (it may have been there already)
    return file;
}

/** Deletes the log. keepTail: its cleaned-up end stays in memory. */
export function discardMpvLog(keepTail = false): void {
    if (keepTail) lastTail = mpvLogTail();
    const file = mpvLogPath();
    if (!existsSync(file)) return;
    try {
        unlinkSync(file);
    } catch (err) {
        // Windows keeps a file that's still open: empty it now, and the next start deletes it
        logger.warn(`Couldn't delete mpv.log, emptying it: ${err}`);
        try { writeFileSync(file, ""); } catch (e) { logger.error(`Couldn't empty mpv.log: ${e}`); }
    }
}

/** A log line without logins, keys, tokens, the rest of any link, or the user's name in a path */
export function redactLogLine(line: string): string {
    return line
        // links keep their host only; a login before it (user:password@) goes
        .replace(/\b([a-z][a-z0-9+.-]*):\/\/([^\s'"/?#]*)[^\s'"]*/gi, (_, scheme: string, authority: string) => `${scheme}://${authority.slice(authority.lastIndexOf("@") + 1)}/…`)
        // headers, up to the end of the line
        .replace(/\b((?:proxy-)?authorization|(?:set-)?cookie|[\w-]*(?:api[-_]?key|token|secret|password|passwd))(['"]?\s*[:=]\s*).*/gi, "$1$2[hidden]")
        .replace(/\b(Bearer|Basic|Stremio)\s+[\w+/=.~-]{8,}/gi, "$1 [hidden]")
        .replace(/[A-Za-z]:[\\/]Users[\\/][^\\/]+/gi, "C:\\Users\\[user]")
        .replace(/\/(home|Users)\/[^/\s]+/g, "/$1/[user]")
        .replace(/\beyJ[\w-]+(?:\.[\w-]*)*/g, "[token]")
        .replace(/[0-9a-f]{32,}/gi, "[hex]")
        // base64 and base64url: long, and with a digit in it (or longer than any word mpv writes)
        .replace(/[A-Za-z0-9+/]{32,}={1,2}/g, "[token]")
        .replace(/(?<![\w-])(?=[A-Za-z_-]*\d)[\w-]{24,}={0,2}/g, "[token]")
        .replace(/[\w-]{40,}={0,2}/g, "[token]");
}

/** The last lines of the log that say something went wrong, cleaned up for a problem report */
export function mpvLogTail(): string {
    try {
        const file = mpvLogPath();
        if (!existsSync(file)) return lastTail;
        const lines = readFileSync(file, "utf8").split(/\r?\n/)
            .filter((l) => /\b(error|fail|warn|cannot|could not|unable|denied|refused|timed out|end-file|http|tls|ssl)\b/i.test(l));
        return lines.slice(-25).map((l) => redactLogLine(l).slice(0, 300)).join("\n") || lastTail;
    } catch (err) {
        logger.warn(`Couldn't read mpv.log: ${err}`);
        return "";
    }
}
