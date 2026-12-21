declare const __VERA_TEMPLATES__: Record<string, string> | undefined;

/**
 * Simple template caching utility for sandboxed preload components.
 * All component HTML templates are embedded at build time via __VERA_TEMPLATES__
 * (and supplied in tests) so no Node fs/path/getBuiltinModule access exists in preload.
 */
class TemplateCache {
    public static load(_componentDir: string, templateName: string): string {
        const embedded = typeof __VERA_TEMPLATES__ !== "undefined" ? __VERA_TEMPLATES__ : undefined;
        if (embedded && Object.prototype.hasOwnProperty.call(embedded, templateName)) {
            return embedded[templateName];
        }
        throw new Error(`Template '${templateName}' is not embedded in the sandboxed bundle.`);
    }

    public static clear(): void {
        // Templates are immutable build-time constants.
    }
}

export default TemplateCache;
