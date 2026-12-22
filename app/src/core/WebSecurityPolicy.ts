import type { Session } from "electron";
import { URLS } from "../constants";

export const VERA_APP_ORIGIN = new URL(URLS.STREMIO_WEB).origin;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const STREAMING_SERVER_PORT = "11470";

/**
 * Stremio addon HTTP protocol endpoints:
 *   <optional-config-prefix>/manifest.json
 *   <optional-config-prefix>/(catalog|meta|stream|subtitles|addon_catalog)/<type>/<id>[/<extra>].json
 */
const STREMIO_ADDON_PATH_RE = /(?:^|\/)(?:manifest\.json|(?:catalog|meta|stream|subtitles|addon_catalog)\/[^/]+\/.+\.json)$/i;

/** Tight allowlist of CORS preflight request headers actually needed by Stremio / Vera. */
const ALLOWED_PREFLIGHT_HEADERS = new Set([
    "accept",
    "accept-language",
    "cache-control",
    "content-type",
    "if-modified-since",
    "if-none-match",
    "pragma",
    "range",
    "x-requested-with",
]);

const DEFAULT_PREFLIGHT_HEADERS = "Content-Type, Range, Accept";

export interface ResponseHeaderDetails {
    url: string;
    method: string;
    resourceType: string;
    statusCode: number;
    initiatorOrigin?: string;
    referrer?: string;
    requestedHeaders?: string;
    responseHeaders?: Record<string, string[]>;
    webContentsId?: number;
    hasFrame?: boolean;
    isTopFrame?: boolean;
    frameUrl?: string;
}

export interface WebSecurityPolicyOptions {
    appOrigin?: string;
    isAllowedWebContents?: (webContentsId: number) => boolean;
}

/**
 * Content-Security-Policy applied to Vera's own web app documents (https://vera-web-cxg.pages.dev).
 * Blocks plugins (<object>/<embed>), base-tag hijacking, clickjacking, file:// loads, and arbitrary
 * third-party scripts while keeping Stremio Web, dxbi.plugin.js, custom themes, addons, local
 * streaming server (127.0.0.1, localhost, [::1]), and embedded players working.
 *
 * Notes on port 11470:
 * - Chromium's CSP parser rejects IPv6 host literals like http://[::1]:* as invalid sources;
 *   http://*:11470 is the narrowest valid directive covering http://[::1]:11470 (and any LAN
 *   streaming server on port 11470) without opening arbitrary HTTP ports.
 * - CORS/PNA header injection stays strictly loopback-only (127.0.0.1, localhost, [::1] on 11470)
 *   so RFC1918 LAN devices never get a renderer PNA bypass; LAN streaming servers must either use
 *   HTTPS (e.g. Stremio's *.strem.rocks:12470, which matches https:) or serve their own CORS/PNA
 *   headers (note Chromium also blocks plain http:// XHR/fetch to non-loopback IPs as Mixed Content).
 * - Stremio's streaming server is HTTP-only (no WebSocket endpoint), so ws://*:11470 is omitted.
 */
export function buildCspHeader(appOrigin: string = VERA_APP_ORIGIN): string {
    return [
        `default-src 'self' https: http://127.0.0.1:* http://localhost:* data: blob:`,
        `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${appOrigin} https://*.strem.io https://www.gstatic.com/cv/js/sender/ https://www.gstatic.com/cast/ https://www.gstatic.com/eureka/clank/ https://appleid.cdn-apple.com/appleauth/ blob:`,
        `style-src 'self' 'unsafe-inline' https: data:`,
        `img-src 'self' https: http://127.0.0.1:* http://localhost:* http://*:11470 data: blob:`,
        `media-src 'self' https: http://127.0.0.1:* http://localhost:* http://*:11470 blob: data:`,
        `connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:* http://*:11470 ws://127.0.0.1:* ws://localhost:* data: blob:`,
        `font-src 'self' https: data:`,
        `worker-src 'self' blob: ${appOrigin}`,
        `frame-src 'self' https:`,
        `object-src 'none'`,
        `base-uri 'self'`,
        `frame-ancestors 'none'`,
    ].join("; ");
}

function getHeaderKey(headers: Record<string, string[]>, name: string): string | undefined {
    const lower = name.toLowerCase();
    return Object.keys(headers).find((k) => k.toLowerCase() === lower);
}

function setHeader(headers: Record<string, string[]>, name: string, value: string[]): void {
    const existing = getHeaderKey(headers, name);
    if (existing && existing !== name) delete headers[existing];
    headers[name] = value;
}

function isOriginMatch(candidate: string | undefined, expectedOrigin: string): boolean {
    if (!candidate) return false;
    try {
        return new URL(candidate).origin === expectedOrigin;
    } catch {
        return false;
    }
}

/** True only for the local Stremio streaming server on loopback port 11470. */
export function isLoopbackStreamingUrl(rawUrl: string): boolean {
    try {
        const u = new URL(rawUrl);
        return (
            u.protocol === "http:" &&
            LOOPBACK_HOSTS.has(u.hostname.toLowerCase()) &&
            u.port === STREAMING_SERVER_PORT
        );
    } catch {
        return false;
    }
}

/** True only for HTTPS Stremio addon protocol endpoints. */
export function isStremioAddonUrl(rawUrl: string): boolean {
    try {
        const u = new URL(rawUrl);
        return u.protocol === "https:" && STREMIO_ADDON_PATH_RE.test(u.pathname);
    } catch {
        return false;
    }
}

/**
 * Filter Access-Control-Request-Headers against the narrow allowlist so preflights
 * never reflect arbitrary or sensitive headers.
 */
export function filterAllowedPreflightHeaders(requestedHeaders?: string): string {
    if (!requestedHeaders || !requestedHeaders.trim()) {
        return DEFAULT_PREFLIGHT_HEADERS;
    }
    const allowed: string[] = [];
    const seen = new Set<string>();
    for (const part of requestedHeaders.split(",")) {
        const name = part.trim().toLowerCase();
        if (!name || seen.has(name) || !ALLOWED_PREFLIGHT_HEADERS.has(name)) continue;
        seen.add(name);
        allowed.push(name);
    }
    return allowed.join(", ");
}

function isFromMainAppFrame(
    details: ResponseHeaderDetails,
    appOrigin: string,
    isAllowedWebContents?: (webContentsId: number) => boolean,
): boolean {
    if (isAllowedWebContents) {
        if (typeof details.webContentsId !== "number" || !isAllowedWebContents(details.webContentsId)) {
            return false;
        }
    }

    const hasFrameContext =
        details.hasFrame === true ||
        details.isTopFrame !== undefined ||
        details.frameUrl !== undefined;

    if (!hasFrameContext) {
        // Web/service worker fetch (details.frame is absent in Electron):
        // require an allowed webContentsId and an exact app-origin initiatorOrigin.
        if (typeof details.webContentsId !== "number") return false;
        return isOriginMatch(details.initiatorOrigin, appOrigin);
    }

    if (details.isTopFrame !== true) return false;
    if (!isOriginMatch(details.frameUrl, appOrigin)) return false;
    if (details.initiatorOrigin !== undefined && !isOriginMatch(details.initiatorOrigin, appOrigin)) {
        return false;
    }
    return true;
}

/**
 * Compute updated response headers (and repaired preflight statusLine when needed) for
 * Electron's session.webRequest.onHeadersReceived.
 * Pure function so it can be unit-tested thoroughly without launching Chromium.
 */
export function applyResponseSecurityHeaders(
    details: ResponseHeaderDetails,
    appOriginOrOptions: string | WebSecurityPolicyOptions = VERA_APP_ORIGIN,
): { responseHeaders: Record<string, string[]>; statusLine?: string } | null {
    const appOrigin = typeof appOriginOrOptions === "string"
        ? appOriginOrOptions
        : (appOriginOrOptions.appOrigin ?? VERA_APP_ORIGIN);
    const isAllowedWebContents = typeof appOriginOrOptions === "string"
        ? undefined
        : appOriginOrOptions.isAllowedWebContents;

    let parsedUrl: URL;
    try {
        parsedUrl = new URL(details.url);
    } catch {
        return null;
    }

    const headers: Record<string, string[]> = { ...(details.responseHeaders || {}) };
    let changed = false;
    let statusLine: string | undefined;

    // 1. Enforce CSP on Vera's own web app documents (mainFrame / subFrame)
    if (
        parsedUrl.origin === appOrigin &&
        (details.resourceType === "mainFrame" || details.resourceType === "subFrame")
    ) {
        setHeader(headers, "Content-Security-Policy", [buildCspHeader(appOrigin)]);
        changed = true;
    }

    // 2. Narrow CORS injection ONLY for requests from Vera's own top-level app frame
    // targeting either the local loopback streaming server (port 11470) or an HTTPS
    // Stremio addon endpoint that lacks its own Access-Control-Allow-Origin header.
    const isLoopback = isLoopbackStreamingUrl(details.url);
    const isAddon = parsedUrl.origin !== appOrigin && isStremioAddonUrl(details.url);

    if ((isLoopback || isAddon) && isFromMainAppFrame(details, appOrigin, isAllowedWebContents)) {
        const existingAcaoKey = getHeaderKey(headers, "access-control-allow-origin");
        const existingAcao = existingAcaoKey ? headers[existingAcaoKey]?.[0]?.trim() : undefined;
        const isOptions = details.method.toUpperCase() === "OPTIONS";
        const isNon2xx = details.statusCode < 200 || details.statusCode >= 300;

        if (!existingAcao) {
            setHeader(headers, "Access-Control-Allow-Origin", [appOrigin]);
            if (isLoopback) {
                // Only allow credentials to the local loopback streaming server, never to remote addons.
                setHeader(headers, "Access-Control-Allow-Credentials", ["true"]);
            }
            const varyKey = getHeaderKey(headers, "vary");
            const existingVary = varyKey ? headers[varyKey].join(", ") : "";
            if (!/\borigin\b/i.test(existingVary)) {
                setHeader(headers, "Vary", [existingVary ? `${existingVary}, Origin` : "Origin"]);
            }
            changed = true;
        }

        if (isLoopback && !getHeaderKey(headers, "access-control-allow-private-network")) {
            setHeader(headers, "Access-Control-Allow-Private-Network", ["true"]);
            changed = true;
        }

        if (isOptions && (!existingAcao || isNon2xx || isLoopback)) {
            if (!getHeaderKey(headers, "access-control-allow-methods")) {
                setHeader(
                    headers,
                    "Access-Control-Allow-Methods",
                    [isLoopback ? "GET, POST, PUT, DELETE, HEAD, OPTIONS" : "GET, HEAD, OPTIONS"],
                );
                changed = true;
            }
            if (!getHeaderKey(headers, "access-control-allow-headers")) {
                const allowHeaders = filterAllowedPreflightHeaders(details.requestedHeaders);
                if (allowHeaders) {
                    setHeader(headers, "Access-Control-Allow-Headers", [allowHeaders]);
                    changed = true;
                }
            }
            if (isNon2xx) {
                statusLine = "HTTP/1.1 204 No Content";
                changed = true;
            }
        }
    }

    if (!changed) return null;
    return statusLine ? { responseHeaders: headers, statusLine } : { responseHeaders: headers };
}

/** Install Vera's CSP + targeted CORS policy on an Electron Session. */
export function installWebSecurityPolicy(
    ses: Session,
    appOriginOrOptions: string | WebSecurityPolicyOptions = VERA_APP_ORIGIN,
): void {
    const preflightRequestedHeaders = new Map<number, string>();

    ses.webRequest.onBeforeSendHeaders((details, callback) => {
        if (details.method.toUpperCase() === "OPTIONS") {
            const reqKey = Object.keys(details.requestHeaders).find(
                (k) => k.toLowerCase() === "access-control-request-headers",
            );
            if (reqKey && details.requestHeaders[reqKey]) {
                preflightRequestedHeaders.set(details.id, details.requestHeaders[reqKey]);
            }
        }
        callback({});
    });

    ses.webRequest.onErrorOccurred((details) => {
        preflightRequestedHeaders.delete(details.id);
    });

    ses.webRequest.onHeadersReceived((details, callback) => {
        const requestedHeaders = preflightRequestedHeaders.get(details.id);
        preflightRequestedHeaders.delete(details.id);
        const frame = details.frame;
        const update = applyResponseSecurityHeaders(
            {
                url: details.url,
                method: details.method,
                resourceType: details.resourceType,
                statusCode: details.statusCode,
                initiatorOrigin: details.initiatorOrigin,
                referrer: details.referrer,
                requestedHeaders,
                responseHeaders: details.responseHeaders,
                webContentsId: details.webContentsId,
                hasFrame: !!frame,
                isTopFrame: frame ? frame.parent === null : undefined,
                frameUrl: frame ? frame.url : undefined,
            },
            appOriginOrOptions,
        );
        if (update) {
            callback({
                responseHeaders: update.responseHeaders,
                ...(update.statusLine ? { statusLine: update.statusLine } : {}),
            });
        } else {
            callback({});
        }
    });
}

/** Any page inside Vera's windows, embedded trailers included */
const PAGE_PERMISSIONS = new Set(["fullscreen", "mediaKeySystem"]);
/**
 * Only Vera's own page: its copy buttons, full screen without a click just before it (as it always had),
 * and Chromium's local network permissions, without which the https page can't reach the streaming server
 * (127.0.0.1:11470), saved downloads or a server on the LAN.
 */
const APP_PERMISSIONS = new Set(["clipboard-sanitized-write", "automatic-fullscreen", "local-network", "local-network-access", "loopback-network"]);

export interface PermissionQuestion {
    permission: string;
    /** the window asking (null: a worker, which has none) */
    webContentsId: number | null;
    /** the page asking: its origin or address */
    requestingUrl: string | undefined;
}

/** Whether a page may have a browser permission. Camera, microphone, location, notifications and the rest: never. */
export function isPermissionAllowed(question: PermissionQuestion, options: WebSecurityPolicyOptions = {}): boolean {
    const { permission, webContentsId, requestingUrl } = question;
    if (webContentsId !== null && options.isAllowedWebContents && !options.isAllowedWebContents(webContentsId)) return false;
    if (PAGE_PERMISSIONS.has(permission)) return webContentsId !== null;
    return APP_PERMISSIONS.has(permission) && isOriginMatch(requestingUrl, options.appOrigin ?? VERA_APP_ORIGIN);
}

/** Electron grants every permission a page asks for unless told otherwise. */
export function installPermissionPolicy(ses: Session, options: WebSecurityPolicyOptions = {}): void {
    ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) =>
        isPermissionAllowed({
            permission,
            webContentsId: webContents ? webContents.id : null,
            requestingUrl: details.requestingUrl || requestingOrigin,
        }, options));
    ses.setPermissionRequestHandler((webContents, permission, callback, details) =>
        callback(isPermissionAllowed({
            permission,
            webContentsId: webContents ? webContents.id : null,
            requestingUrl: details.requestingUrl,
        }, options)));
    // USB, HID, serial and Bluetooth devices
    ses.setDevicePermissionHandler(() => false);
}
