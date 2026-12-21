import { closeSync, openSync, readFileSync, readSync } from "fs";
import type { MetaData } from "../interfaces/MetaData";
import ExtractMetaData from "./ExtractMetaData";
import logger from "./logger";

/**
 * Main-process-only helper that reads metadata headers from a file on disk.
 * Kept separate from ExtractMetaData.ts so preload bundles never pull in Node's fs module.
 */
export function extractMetadataFromFile(filePath: string): MetaData | null {
    try {
        let fileContent = "";
        let bytesRead = 0;
        const fd = openSync(filePath, "r");
        try {
            const buf = Buffer.allocUnsafe(4096);
            bytesRead = readSync(fd, buf, 0, buf.length, 0);
            fileContent = buf.toString("utf8", 0, bytesRead);
        } finally {
            closeSync(fd);
        }
        let metadata = ExtractMetaData.extractMetadataFromText(fileContent);
        if (!metadata && bytesRead >= 4096) {
            metadata = ExtractMetaData.extractMetadataFromText(readFileSync(filePath, "utf8"));
        }

        if (!metadata) {
            logger.error("Metadata comments not found in the file: " + filePath);
        }

        return metadata;
    } catch (error) {
        logger.error("Error reading the file: " + (error as Error).message);
        return null;
    }
}
