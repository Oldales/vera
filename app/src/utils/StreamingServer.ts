import { fork, execFileSync, type ChildProcess } from "child_process";
import { createWriteStream, existsSync, mkdirSync, chmodSync, unlinkSync, readFileSync, writeFileSync, statSync, lstatSync, mkdtempSync, renameSync, rmSync } from "fs";
import { basename, join } from "path";
import { getLogger } from "./logger";
import Properties from "../core/Properties";
import https from "https";
import { shell } from "electron";
import { FFMPEG_URLS, MACOS_FFPROBE_URLS, SERVER_JS_URL } from "../constants";
import { resolveContainedPath, sanitizeHttpsUrl, validateArchiveEntries, windowsSystemTool } from "./Security";

const BINARY_NAME_RE = /^[a-zA-Z0-9._-]+$/;
const SERVER_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SERVER_JS_URL_RE = /^https:\/\/dl\.strem\.io\/server\/v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\/desktop\/server\.js$/;
const MAX_REDIRECTS = 10;

class StreamingServer {
    private static logger = getLogger("StreamingServer");
    public static latestServerJsUrl: string = "";

    // Use config directory instead of executable directory for cross-platform compatibility (especially AppImage)
    private static streamingServerDir = join(Properties.enhancedPath, "streamingserver");
    private static serverScriptPath = join(this.streamingServerDir, "server.js");
    private static logFilePath = join(Properties.enhancedPath, "stremio-server.log");
    private static hideWindowsPath = join(this.streamingServerDir, "dxbi-hide-windows.js");
    private static binsCachePath = join(this.streamingServerDir, "bins-cache.json");

    // dx.bi is a GUI app without a console, so on Windows every console program server.js starts
    // (ffmpeg, ffprobe, wmic, powershell for Local Files) opened a terminal window that flashed and closed.
    // server.js never passes windowsHide, so this is loaded with --require to default it on.
    private static readonly HIDE_WINDOWS_JS = `"use strict";
const cp = require("child_process");
for (const name of ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync"]) {
    const original = cp[name];
    cp[name] = function (file, ...rest) {
        // spawn/execFile take an args array before the options
        const at = Array.isArray(rest[0]) || (rest[0] == null && rest.length > 1) ? 1 : 0;
        const options = rest[at];
        if (options && typeof options === "object") rest[at] = { ...options, windowsHide: true };
        else if (options == null) rest[at] = { windowsHide: true };
        else rest.splice(at, 0, { windowsHide: true }); // a callback where the options would be
        return original.call(this, file, ...rest);
    };
}
`;

    private static getFFmpegUrl(): string {
        const platform =
            process.platform === "win32" || process.platform === "darwin"
                ? process.platform
                : "linux";

        if (process.arch !== "x64" && process.arch !== "arm64") throw new Error(`Unsupported architecture: ${process.arch}`);

        return FFMPEG_URLS[platform][process.arch];
    }

    private static getMacOSFFprobeUrl(): string {
        if (process.arch !== "x64" && process.arch !== "arm64") throw new Error(`Unsupported architecture: ${process.arch}`);
        return MACOS_FFPROBE_URLS[process.arch];
    }

    // Get the directory where server.js should be placed
    public static getStreamingServerDir(): string {
        return this.streamingServerDir;
    }

    // Check if server.js exists
    public static serverJsExists(): boolean {
        return existsSync(this.serverScriptPath);
    }

    // Open the streaming server directory in the file manager
    public static openStreamingServerDir(): void {
        if (!existsSync(this.streamingServerDir)) {
            mkdirSync(this.streamingServerDir, { recursive: true });
        }
        shell.openPath(this.streamingServerDir);
    }

    private static systemBinaryCache = new Map<string, string | null>();

    // Check if system ffmpeg/ffprobe are available and working
    private static getSystemBinaryPath(binary: string): string | null {
        if (!BINARY_NAME_RE.test(binary)) return null;
        if (this.systemBinaryCache.has(binary)) return this.systemBinaryCache.get(binary)!;
        let found: string | null = null;
        try {
            // cmd.exe has no `which`; `where` lists every match, the first one is what runs
            // ($PATH: keeps where.exe out of the folder Vera was started from)
            const [lookupCmd, wanted] = process.platform === "win32" ? [windowsSystemTool("where.exe"), `$PATH:${binary}`] : ["which", binary];
            const result = execFileSync(lookupCmd, [wanted], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
            const path = result.split(/\r?\n/)[0].trim();
            if (path && existsSync(path)) {
                if (this.canRun(path)) {
                    this.logger.info(`Found system ${binary} at: ${path}`);
                    found = path;
                } else {
                    this.logger.warn(`Ignoring system ${binary} at ${path}: it doesn't start.`);
                }
            }
        } catch {
            // lookup failed, binary not found
        }
        this.systemBinaryCache.set(binary, found);
        return found;
    }

    // An incomplete copy (e.g. a shared build without its DLLs) exists but can't start
    public static canRun(binaryPath: string): boolean {
        try {
            execFileSync(binaryPath, ["-version"], { stdio: "ignore", timeout: 10000, windowsHide: true });
            return true;
        } catch {
            return false;
        }
    }

    // Get the best available ffmpeg path (prefer system, fallback to downloaded)
    public static getFFmpegPath(): string {
        // First, try system ffmpeg
        const systemFFmpeg = this.getSystemBinaryPath("ffmpeg");
        if (systemFFmpeg) {
            return systemFFmpeg;
        }

        // Fall back to downloaded version
        const downloadedPath = process.platform == "win32"
            ? join(this.streamingServerDir, "ffmpeg.exe")
            : join(this.streamingServerDir, "ffmpeg");
        return downloadedPath;
    }

    // Get the best available ffprobe path (prefer system, fallback to downloaded)
    public static getFFprobePath(): string {
        // First, try system ffprobe
        const systemFFprobe = this.getSystemBinaryPath("ffprobe");
        if (systemFFprobe) {
            return systemFFprobe;
        }

        // Fall back to downloaded version
        const downloadedPath = process.platform == "win32"
            ? join(this.streamingServerDir, "ffprobe.exe")
            : join(this.streamingServerDir, "ffprobe");
        return downloadedPath;
    }

    // allowedHosts: the only hosts the link and every redirect may be on (any HTTPS host without it)
    public static async downloadFile(url: string, dest: string, allowedHosts?: readonly string[]): Promise<void> {
        const allowed = (link: string) => !allowedHosts || allowedHosts.includes(new URL(link).host);
        const initialUrl = sanitizeHttpsUrl(url);
        if (!initialUrl) throw new Error(`Refusing non-HTTPS download URL: ${url}`);
        if (!allowed(initialUrl)) throw new Error(`Refusing download from ${new URL(initialUrl).host}`);

        return new Promise((resolve, reject) => {
            const file = createWriteStream(dest);
            // (a full disk, or a folder that can't be written: with nobody listening, the error stopped the whole app)
            file.on("error", reject);

            const request = (downloadUrl: string, hop: number) => {
                if (hop > MAX_REDIRECTS) {
                    file.close();
                    reject(new Error(`Too many redirects downloading ${url}`));
                    return;
                }
                https.get(downloadUrl, { headers: { "User-Agent": "dxbi" } }, (res) => {
                    // Handle redirects (GitHub releases use redirects)
                    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                        res.resume();
                        const resolved = new URL(res.headers.location, downloadUrl).toString();
                        const safeRedirect = sanitizeHttpsUrl(resolved);
                        if (!safeRedirect) {
                            file.close();
                            reject(new Error(`Refusing non-HTTPS redirect: ${resolved}`));
                            return;
                        }
                        if (!allowed(safeRedirect)) {
                            file.close();
                            reject(new Error(`Refusing redirect to ${new URL(safeRedirect).host}`));
                            return;
                        }
                        // (GitHub signs these links: the host says enough)
                        this.logger.info(`Following redirect to: ${new URL(safeRedirect).host}`);
                        request(safeRedirect, hop + 1);
                        return;
                    }

                    if (res.statusCode !== 200) {
                        res.resume();
                        file.close();
                        reject(new Error(`Failed to download ${url}: HTTP ${res.statusCode}`));
                        return;
                    }

                    res.pipe(file);
                    file.on("error", () => res.destroy());
                    file.on("finish", () => {
                        file.close(() => resolve());
                    });
                    res.on("error", (err) => {
                        file.close();
                        reject(err);
                    });
                }).on("error", (err) => {
                    file.close();
                    reject(err);
                });
            };

            request(initialUrl, 0);
        });
    }

    // Checks every entry's path and kind before anything is unpacked: only plain files and folders that stay
    // inside the folder they're unpacked in
    private static validateArchive(format: "tar" | "zip", program: string, archivePath: string): string[] {
        const list = (args: string[]) => execFileSync(program, [...args, archivePath], {
            encoding: "utf8",
            windowsHide: true,
            maxBuffer: 16 * 1024 * 1024,
        }).split(/\r?\n/).filter(Boolean);
        const entries = list([format === "tar" ? "-tf" : "-Z1"]);
        validateArchiveEntries(entries, { format, lines: list([format === "tar" ? "-tvf" : "-Z"]) });
        return entries;
    }

    // Puts one unpacked program in place in a single step, and nothing but a real file: a link could point anywhere
    private static installBinary(source: string, target: string): void {
        const found = lstatSync(source);
        if (!found.isFile() || found.size === 0) throw new Error(`${basename(source)} in the FFmpeg archive isn't a file`);
        if (process.platform !== "win32") chmodSync(source, 0o755);
        renameSync(source, target);
    }

    // Downloads ffmpeg and ffprobe into targetDir (dx.bi's own streaming server folder by default). They're
    // unpacked in a private folder first (inside targetDir, so the move is one rename on the same disk) and only
    // those two files leave it.
    public static async downloadAndExtractFFmpeg(targetDir: string = this.streamingServerDir): Promise<boolean> {
        const { platform } = process;
        if (platform !== "linux" && platform !== "darwin" && platform !== "win32") return false;
        const exe = platform === "win32" ? ".exe" : "";
        let tempDir = "";

        try {
            if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true });
            tempDir = mkdtempSync(join(targetDir, ".ffmpeg-"));
            chmodSync(tempDir, 0o700);
            const unpacked = join(tempDir, "unpacked");
            mkdirSync(unpacked, { mode: 0o700 });

            const archiveUrl = this.getFFmpegUrl();
            const archivePath = join(tempDir, platform === "linux" ? "ffmpeg-release.tar.xz" : "ffmpeg-release.zip");
            this.logger.info(`Downloading FFmpeg from ${archiveUrl}...`);
            await this.downloadFile(archiveUrl, archivePath);
            this.logger.info("FFmpeg archive downloaded. Extracting...");

            let binDir: string | null = unpacked;
            if (platform === "darwin") {
                // Two archives, each with one program and no folder
                this.validateArchive("zip", "unzip", archivePath);
                execFileSync("unzip", ["-o", archivePath, "-d", unpacked], { encoding: "utf8" });

                const ffprobeArchivePath = join(tempDir, "ffprobe-release.zip");
                this.logger.info(`FFmpeg extracted successfully. Downloading FFprobe from ${this.getMacOSFFprobeUrl()}...`);
                await this.downloadFile(this.getMacOSFFprobeUrl(), ffprobeArchivePath);
                this.logger.info("FFprobe archive downloaded. Extracting...");
                this.validateArchive("zip", "unzip", ffprobeArchivePath);
                execFileSync("unzip", ["-o", ffprobeArchivePath, "-d", unpacked], { encoding: "utf8" });
            } else {
                // Windows unpacks its zip with its own System32\tar.exe (avoids external extractors)
                const tarBin = platform === "win32" ? windowsSystemTool("tar.exe") : "tar";
                const entries = this.validateArchive("tar", tarBin, archivePath);
                execFileSync(tarBin, ["-xf", archivePath, "-C", unpacked], {
                    windowsHide: true,
                    stdio: ["ignore", "ignore", "pipe"],
                    encoding: "utf8",
                });

                // Everything is in one folder: named after the version (Linux) or the archive (Windows)
                const topDir = platform === "win32" ? basename(new URL(archiveUrl).pathname, ".zip") : entries[0]?.split("/")[0] || "";
                binDir = resolveContainedPath(unpacked, topDir);
                if (!binDir) throw new Error(`Unsafe top-level folder in FFmpeg archive: ${topDir}`);
                if (platform === "win32") binDir = join(binDir, "bin");
            }

            for (const name of ["ffmpeg", "ffprobe"]) this.installBinary(join(binDir, name + exe), join(targetDir, name + exe));
            this.logger.info("FFmpeg and FFprobe extracted successfully.");
            return true;
        } catch (error) {
            this.logger.error(`Failed to download/extract FFmpeg: ${error}`);
            return false;
        } finally {
            if (tempDir) {
                try {
                    rmSync(tempDir, { recursive: true, force: true });
                } catch (error) {
                    this.logger.warn(`Couldn't remove ${tempDir}: ${error}`);
                }
            }
        }
    }

    public static async ensureStreamingServerFiles(): Promise<"ready" | "missing_server_js" | "missing_ffmpeg"> {
        try {
            // Create directory if it doesn't exist
            if (!existsSync(this.streamingServerDir)) {
                this.logger.info(`Creating streaming server directory: ${this.streamingServerDir}`);
                mkdirSync(this.streamingServerDir, { recursive: true });
            }

            // server.js is downloaded by checkServerJsUpdate(); still missing means that failed
            if (!existsSync(this.serverScriptPath)) {
                this.logger.warn("server.js not found (the download failed). Showing the manual steps.");
                return "missing_server_js";
            }

            // Check if we need to download ffmpeg/ffprobe
            // Only download if system versions are not available
            const systemFFmpeg = this.getSystemBinaryPath("ffmpeg");
            const systemFFprobe = this.getSystemBinaryPath("ffprobe");

            let finalFFmpeg = systemFFmpeg;
            let finalFFprobe = systemFFprobe;

            if (systemFFmpeg && systemFFprobe) {
                this.logger.info("Using system ffmpeg and ffprobe.");
            } else {
                // Need to download ffmpeg binaries
                const downloadedFFmpeg = process.platform == "win32"
                    ? join(this.streamingServerDir, "ffmpeg.exe")
                    : join(this.streamingServerDir, "ffmpeg");
                const downloadedFFprobe = process.platform == "win32"
                    ? join(this.streamingServerDir, "ffprobe.exe")
                    : join(this.streamingServerDir, "ffprobe");

                if (!existsSync(downloadedFFmpeg) || !existsSync(downloadedFFprobe)) {
                    this.logger.info("System ffmpeg/ffprobe not found. Downloading...");
                    const success = await this.downloadAndExtractFFmpeg();
                    if (!success) {
                        this.logger.error("Failed to download FFmpeg binaries and system ffmpeg not available.");
                        return "missing_ffmpeg";
                    }
                }
                finalFFmpeg = finalFFmpeg || downloadedFFmpeg;
                finalFFprobe = finalFFprobe || downloadedFFprobe;
            }

            if (finalFFmpeg && finalFFprobe && existsSync(finalFFmpeg) && existsSync(finalFFprobe)) {
                this.saveBinsCache(finalFFmpeg, finalFFprobe);
            }

            this.logger.info("All streaming server files are ready.");
            return "ready";

        } catch (error) {
            this.logger.error(`Failed to ensure streaming server files: ${error}`);
            return "missing_ffmpeg";
        }
    }

    private static saveBinsCache(ffmpeg: string, ffprobe: string): void {
        try {
            const serverStat = statSync(this.serverScriptPath);
            const ffmpegStat = statSync(ffmpeg);
            const ffprobeStat = statSync(ffprobe);
            if (serverStat.size <= 0 || ffmpegStat.size <= 0 || ffprobeStat.size <= 0) return;
            writeFileSync(this.binsCachePath, JSON.stringify({
                ffmpeg,
                ffprobe,
                serverSize: serverStat.size,
                serverMtimeMs: serverStat.mtimeMs,
                ffmpegSize: ffmpegStat.size,
                ffmpegMtimeMs: ffmpegStat.mtimeMs,
                ffprobeSize: ffprobeStat.size,
                ffprobeMtimeMs: ffprobeStat.mtimeMs,
            }));
        } catch { /* non-fatal */ }
    }

    public static getFastReadyBins(): { ffmpeg: string; ffprobe: string } | null {
        if (!existsSync(this.serverScriptPath) || !existsSync(this.binsCachePath)) return null;
        try {
            const parsed = JSON.parse(readFileSync(this.binsCachePath, "utf8"));
            if (
                !parsed ||
                typeof parsed.ffmpeg !== "string" || !parsed.ffmpeg ||
                typeof parsed.ffprobe !== "string" || !parsed.ffprobe
            ) {
                return null;
            }
            const serverStat = statSync(this.serverScriptPath);
            const ffmpegStat = statSync(parsed.ffmpeg);
            const ffprobeStat = statSync(parsed.ffprobe);
            if (
                serverStat.size > 0 && serverStat.size === parsed.serverSize && serverStat.mtimeMs === parsed.serverMtimeMs &&
                ffmpegStat.size > 0 && ffmpegStat.size === parsed.ffmpegSize && ffmpegStat.mtimeMs === parsed.ffmpegMtimeMs &&
                ffprobeStat.size > 0 && ffprobeStat.size === parsed.ffprobeSize && ffprobeStat.mtimeMs === parsed.ffprobeMtimeMs
            ) {
                return { ffmpeg: parsed.ffmpeg, ffprobe: parsed.ffprobe };
            }
        } catch { /* ignore invalid cache */ }
        return null;
    }

    public static async streamingServerDirExists() {
        // Check if server.js exists and we have ffmpeg/ffprobe available (either system or downloaded)
        if (!existsSync(this.streamingServerDir) || !existsSync(this.serverScriptPath)) {
            return false;
        }

        const ffmpegPath = this.getFFmpegPath();
        const ffprobePath = this.getFFprobePath();

        if (!existsSync(ffmpegPath) || !existsSync(ffprobePath)) {
            return false;
        }

        return true;
    }

    private static async fetchText(url: string): Promise<string> {
        const initialUrl = sanitizeHttpsUrl(url);
        if (!initialUrl) throw new Error(`Refusing non-HTTPS fetch URL: ${url}`);

        return new Promise((resolve, reject) => {
            const request = (fetchUrl: string, hop: number) => {
                if (hop > MAX_REDIRECTS) {
                    reject(new Error(`Too many redirects fetching ${url}`));
                    return;
                }
                https.get(fetchUrl, { headers: { "User-Agent": "dxbi" } }, (res) => {
                    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                        res.resume();
                        const resolved = new URL(res.headers.location, fetchUrl).toString();
                        const safeRedirect = sanitizeHttpsUrl(resolved);
                        if (!safeRedirect) {
                            reject(new Error(`Refusing non-HTTPS redirect: ${resolved}`));
                            return;
                        }
                        request(safeRedirect, hop + 1);
                        return;
                    }
                    if (res.statusCode !== 200) {
                        res.resume();
                        reject(new Error(`HTTP ${res.statusCode}`));
                        return;
                    }
                    let data = '';
                    res.on('data', chunk => data += chunk);
                    res.on('end', () => resolve(data));
                }).on("error", err => reject(err));
            };
            request(initialUrl, 0);
        });
    }

    // Keeps Stremio's streaming server (server.js) present and current by itself: it's fetched from
    // Stremio's own download server, at the version Stremio Service currently ships
    public static async checkServerJsUpdate(): Promise<void> {
        let latestVersion = "";
        try {
            this.logger.info("Checking for server.js updates...");
            const tomlContent = await this.fetchText("https://raw.githubusercontent.com/Stremio/stremio-service/refs/heads/master/Cargo.toml");
            const match = tomlContent.match(/\[package\.metadata\.server\][\s\S]*?version\s*=\s*"([^"]+)"/);
            // Cargo.toml writes it as "v4.20.17", and so does Stremio's download folder
            const version = match ? match[1].replace(/^v/, "") : "";
            if (SERVER_VERSION_RE.test(version)) {
                latestVersion = `v${version}`;
            } else if (match) {
                this.logger.warn(`Ignoring invalid server.js version in Cargo.toml: ${match[1]}`);
            } else {
                this.logger.warn("Could not extract server.js version from Cargo.toml");
            }
        } catch (error) {
            this.logger.warn("Couldn't check the latest server.js version: " + error);
        }

        const currentVersionPath = join(this.streamingServerDir, "version.txt");
        const currentVersion = existsSync(currentVersionPath) ? readFileSync(currentVersionPath, "utf8").trim() : "";
        const present = existsSync(this.serverScriptPath);

        if (present && (!latestVersion || currentVersion === latestVersion)) {
            this.logger.info(`server.js is up to date (${currentVersion || "unknown version"})`);
            return;
        }

        // No version found online: still fetch the known-good one when it's missing altogether
        const downloadUrl = latestVersion ? `https://dl.strem.io/server/${latestVersion}/desktop/server.js` : SERVER_JS_URL;
        if (!SERVER_JS_URL_RE.test(downloadUrl)) {
            this.logger.error(`Refusing unexpected server.js link: ${downloadUrl}`);
            return;
        }
        this.latestServerJsUrl = downloadUrl;

        try {
            if (!existsSync(this.streamingServerDir)) mkdirSync(this.streamingServerDir, { recursive: true });
            const partial = this.serverScriptPath + ".download";
            this.logger.info(`Downloading server.js ${latestVersion || ""} from ${downloadUrl}...`);
            await this.downloadFile(downloadUrl, partial, ["dl.strem.io"]);
            // a real server.js is several megabytes; anything tiny is an error page
            if (statSync(partial).size < 100 * 1024) throw new Error("the download was incomplete");
            renameSync(partial, this.serverScriptPath);
            writeFileSync(currentVersionPath, latestVersion || "", "utf8");
            this.logger.info(`server.js ${latestVersion} is ready.`);
        } catch (error) {
            // An existing server.js keeps working; a missing one falls back to the manual steps
            this.logger.error("Failed to download server.js: " + error);
            try { unlinkSync(this.serverScriptPath + ".download"); } catch {}
        }
    }

    private static child: ChildProcess | null = null;
    private static quitting = false;

    /**
     * Vera is closing: the server goes now, with any ffmpeg it started. Left running, it keeps its port, and
     * Vera.exe itself, from the next start or an update.
     */
    public static stop(): void {
        this.quitting = true;
        const child = this.child;
        if (!child) return;
        this.child = null;
        this.logger.info("Shutting down streaming server...");
        if (process.platform === "win32" && child.pid !== undefined) {
            try {
                // (kill() would end only the server and leave its ffmpeg)
                execFileSync(windowsSystemTool("taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 3000, stdio: "ignore" });
                return;
            } catch (error) {
                this.logger.warn("taskkill couldn't stop the streaming server: " + error);
            }
        }
        child.kill("SIGINT");
        // one that ignores that doesn't outlive Vera
        process.once("exit", () => { child.kill("SIGKILL"); });
    }

    public static start(bins?: { ffmpeg: string; ffprobe: string }) {
        if (!existsSync(this.streamingServerDir)) {
            this.logger.warn(`Streaming server directory not found, creating: ${this.streamingServerDir}.`);
            mkdirSync(this.streamingServerDir);
        }

        if (!existsSync(this.serverScriptPath)) {
            this.logger.error("Server script not found: " + this.serverScriptPath);
            process.exit(1);
        }

        const ffmpegPath = bins?.ffmpeg || this.getFFmpegPath();
        const ffprobePath = bins?.ffprobe || this.getFFprobePath();

        if (!existsSync(ffmpegPath)) {
            this.logger.error(`FFmpeg not found: ${ffmpegPath}`);
        }

        if (!existsSync(ffprobePath)) {
            this.logger.error(`FFprobe not found: ${ffprobePath}`);
        }

        this.logger.info(`Using FFmpeg: ${ffmpegPath}`);
        this.logger.info(`Using FFprobe: ${ffprobePath}`);

        const logStream = createWriteStream(this.logFilePath, { flags: "a" });

        const execArgv: string[] = [];
        if (process.platform === "win32") {
            try {
                writeFileSync(this.hideWindowsPath, StreamingServer.HIDE_WINDOWS_JS, "utf8");
                execArgv.push("--require", this.hideWindowsPath);
            } catch (error) {
                this.logger.warn("Couldn't write the hidden-window helper: " + error);
            }
        }

        setTimeout(() => {
            if (this.quitting) return;
            const startedAt = Date.now();
            const child = fork(this.serverScriptPath, [], {
                stdio: ["ignore", "pipe", "pipe", "ipc"],
                execArgv,
                env: {
                    ...process.env,
                    FFMPEG_BIN: ffmpegPath,
                    FFPROBE_BIN: ffprobePath,
                },
            });

            this.child = child;
            // (without a listener, a server that can't start takes Vera down with it)
            child.on("error", (error) => {
                this.logger.error("Streaming server: " + error);
                if (child.pid === undefined && this.child === child) this.child = null;
            });

            child.on("exit", (code) => {
                if (this.child === child) this.child = null;
                if (code !== 0 && code !== null && Date.now() - startedAt < 5000) {
                    try {
                        if (existsSync(this.binsCachePath)) unlinkSync(this.binsCachePath);
                    } catch { /* non-fatal */ }
                }
            });

            if (child.stdout) child.stdout.pipe(logStream);
            if (child.stderr) child.stderr.pipe(logStream);

            this.logger.info("Streaming server started with PID: " + child.pid);

            process.on("exit", () => {
                logStream.end();
                this.stop();
            });
        }, 0);
    }
}

export default StreamingServer;
