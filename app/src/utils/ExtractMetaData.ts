import {
    MetaData,
    MetadataKey,
    REQUIRED_METADATA_KEYS,
    ALL_METADATA_KEYS,
} from "../interfaces/MetaData";
import logger from "./logger";

function getFs(): typeof import("fs") {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
    const mod = getBuiltin?.("fs") as typeof import("fs") | undefined;
    if (!mod) throw new Error("fs module is only available in the main process");
    return mod;
}

class ExtractMetaData {
    /**
     * Parse metadata from a comment block in the format:
     * /** @key value *\/
    */
    private static parseMetadataFromContent(content: string): MetaData | null {
        const blockMatch = content.match(/\/\*\*([\s\S]*?)\*\//);
        if (!blockMatch) return null;

        const result: Partial<MetaData> = {};
        const tagRegex = /@(\w+)\s+([^\n\r]+)/g;

        for (const [, rawKey, rawValue] of blockMatch[1].matchAll(tagRegex)) {
            if (!ALL_METADATA_KEYS.includes(rawKey as MetadataKey)) continue;

            const key = rawKey as MetadataKey;
            if (result[key] !== undefined) continue;

            const cleanValue = rawValue.trim();

            if (key === "requirements") {
                try {
                    const parsed = JSON.parse(cleanValue);
                    result[key] = Array.isArray(parsed) ? parsed : [];
                } catch {
                    result[key] = cleanValue
                        .replace(/[\[\]]/g, '')
                        .split(',')
                        .map(s => s.trim().replace(/['"]/g, '')) 
                        .filter(Boolean);
                }
            } else {
                (result as any)[key] = cleanValue;
            }
        }

        for (const key of REQUIRED_METADATA_KEYS) {
            if (!result[key]) return null;
        }

        return result as MetaData;
    }

    public static extractMetadataFromFile(filePath: string): MetaData | null {
        try {
            const fs = getFs();
            let fileContent = "";
            let bytesRead = 0;
            const fd = fs.openSync(filePath, "r");
            try {
                const buf = Buffer.allocUnsafe(4096);
                bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
                fileContent = buf.toString("utf8", 0, bytesRead);
            } finally {
                fs.closeSync(fd);
            }
            let metadata = this.parseMetadataFromContent(fileContent);
            if (!metadata && bytesRead >= 4096) {
                metadata = this.parseMetadataFromContent(fs.readFileSync(filePath, "utf8"));
            }
            
            if (!metadata) {
                logger.error('Metadata comments not found in the file: ' + filePath);
            }
            
            return metadata;
        } catch (error) {
            logger.error('Error reading the file: ' + (error as Error).message);
            return null;
        }
    }

    public static extractMetadataFromText(textContent: string): MetaData | null {
        const metadata = this.parseMetadataFromContent(textContent);
        if (!metadata) return null;
        
        return metadata;
    }
}

export default ExtractMetaData;