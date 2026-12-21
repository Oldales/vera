declare const __VERA_TEMPLATES__: Record<string, string> | undefined;

/**
 * Simple template caching utility.
 * In the sandboxed preload bundle, templates are embedded at build time via __VERA_TEMPLATES__
 * so no Node fs/path APIs are needed. In Node unit tests, falls back to reading from disk.
 */
class TemplateCache {
    private static cache = new Map<string, string>();

    public static load(componentDir: string, templateName: string): string {
        const embedded = typeof __VERA_TEMPLATES__ !== "undefined" ? __VERA_TEMPLATES__ : undefined;
        if (embedded && Object.prototype.hasOwnProperty.call(embedded, templateName)) {
            return embedded[templateName];
        }

        const cacheKey = `${componentDir}/${templateName}`;

        if (!this.cache.has(cacheKey)) {
            const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
            const fsMod = getBuiltin?.("fs") as typeof import("fs") | undefined;
            const pathMod = getBuiltin?.("path") as typeof import("path") | undefined;
            if (!fsMod || !pathMod) {
                throw new Error(`Template '${templateName}' is not embedded in the sandboxed bundle.`);
            }
            const templatePath = pathMod.join(componentDir, `${templateName}.html`);
            this.cache.set(cacheKey, fsMod.readFileSync(templatePath, 'utf8'));
        }

        return this.cache.get(cacheKey)!;
    }

    public static clear(): void {
        this.cache.clear();
    }
}

export default TemplateCache;
