import {
    MetaData,
    MetadataKey,
    REQUIRED_METADATA_KEYS,
    ALL_METADATA_KEYS,
} from "../interfaces/MetaData";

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

    public static extractMetadataFromText(textContent: string): MetaData | null {
        const metadata = this.parseMetadataFromContent(textContent);
        if (!metadata) return null;
        
        return metadata;
    }
}

export default ExtractMetaData;