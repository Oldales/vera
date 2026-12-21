import type { Session } from "electron";
import { URLS } from "../constants";

export const VERA_APP_ORIGIN = new URL(URLS.STREMIO_WEB).origin;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export interface ResponseHeaderDetails {
    url: string;
    method: string;
    resourceType: string;
    statusCode: number;
    initiator?: string;
    referrer?: string;
    requestedHeaders?: string;
    responseHeaders?: Record<string, string[]>;
}

/**
 * Content-Security-Policy applied to Vera's own web app documents (https://vera-web-cxg.pages.dev).
 * Blocks plugins (<object>/<embed>), base-tag hijacking, clickjacking, file:// loads, and arbitrary
 * third-party scripts while keeping Stremio Web, dxbi.plugin.js, custom themes, addons, local streaming
 * server, and embedded players working.
 */
export function buildCspHeader(appOrigin: string = VERA_APP_ORIGIN): string {
    return [
        `default-src 'self' https: http://127.0.0.1:* http://localhost:* data: blob:`,
        `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${appOrigin} https://*.strem.io blob:`,
        `style-src 'self' 'unsafe-inline' https: data:`,
        `img-src 'self' https: http://127.0.0.1:* http://localhost:* data: blob:`,
        `media-src 'self' https: http://127.0.0.1:* http://localhost:* blob: data:`,
        `connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* data: blob:`,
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

export function isLoopbackStreamingUrl(rawUrl: string): boolean {
    try {
        const u = new URL(rawUrl);
        return u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
    } catch {
        return false;
    }
}

/**
 * Compute updated response headers for Electron's session.webRequest.onHeadersReceived.
 * Pure function so it can be unit-tested thoroughly without launching Chromium.
 */
export function applyResponseSecurityHeaders(
    details: ResponseHeaderDetails,
    appOrigin: string = VERA_APP_ORIGIN,
): { responseHeaders: Record<string, string[]>; statusLine?: string } | null {
    let parsedUrl: URL;
    try {
        parsedUrl = new URL(details.url);
    } catch {
        return null;
    }

    const headers: Record<string, string[]> = { ...(details.responseHeaders || {}) };
    let changed = false;

    // 1. Enforce CSP on Vera's own web app documents (mainFrame / subFrame)
    if (
        parsedUrl.origin === appOrigin &&
        (details.resourceType === "mainFrame" || details.resourceType === "subFrame")
    ) {
        setHeader(headers, "Content-Security-Policy", [buildCspHeader(appOrigin)]);
        changed = true;
    }

    // 2. Targeted CORS injection ONLY for requests initiated by Vera's own app origin
    // (never relaxes Same-Origin Policy for third-party iframes such as anime embeds)
    const fromAppOrigin =
        isOriginMatch(details.initiator, appOrigin) ||
        (!details.initiator && isOriginMatch(details.referrer, appOrigin));

    const isCrossOriginTarget =
        parsedUrl.origin !== appOrigin &&
        (parsedUrl.protocol === "https:" || isLoopbackStreamingUrl(details.url));

    if (fromAppOrigin && isCrossOriginTarget) {
        const existingAcaoKey = getHeaderKey(headers, "access-control-allow-origin");
        const existingAcao = existingAcaoKey ? headers[existingAcaoKey]?.[0]?.trim() : undefined;

        if (!existingAcao) {
            setHeader(headers, "Access-Control-Allow-Origin", [appOrigin]);
            setHeader(headers, "Access-Control-Allow-Credentials", ["true"]);
            const varyKey = getHeaderKey(headers, "vary");
            const existingVary = varyKey ? headers[varyKey].join(", ") : "";
            if (!/\borigin\b/i.test(existingVary)) {
                setHeader(headers, "Vary", [existingVary ? `${existingVary}, Origin` : "Origin"]);
            }
            changed = true;
        }

        if (isLoopbackStreamingUrl(details.url) && !getHeaderKey(headers, "access-control-allow-private-network")) {
            setHeader(headers, "Access-Control-Allow-Private-Network", ["true"]);
            changed = true;
        }

        if (details.method.toUpperCase() === "OPTIONS") {
            if (!getHeaderKey(headers, "access-control-allow-methods")) {
                setHeader(headers, "Access-Control-Allow-Methods", ["GET, POST, PUT, DELETE, HEAD, OPTIONS"]);
                changed = true;
            }
            if (!getHeaderKey(headers, "access-control-allow-headers")) {
                const allowHeaders = details.requestedHeaders?.trim()
                    || "Content-Type, Authorization, Range, Accept, X-Requested-With";
                setHeader(headers, "Access-Control-Allow-Headers", [allowHeaders]);
                changed = true;
            }
        }
    }

    return changed ? { responseHeaders: headers } : null;
}

/** Install Vera's CSP + targeted CORS policy on an Electron Session. */
export function installWebSecurityPolicy(ses: Session, appOrigin: string = VERA_APP_ORIGIN): void {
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
        const update = applyResponseSecurityHeaders(
            {
                url: details.url,
                method: details.method,
                resourceType: details.resourceType,
                statusCode: details.statusCode,
                initiator: (details as unknown as { initiator?: string }).initiator,
                referrer: details.referrer,
                requestedHeaders,
                responseHeaders: details.responseHeaders,
            },
            appOrigin,
        );
        if (update) {
            callback({ responseHeaders: update.responseHeaders });
        } else {
            callback({});
        }
    });
}
