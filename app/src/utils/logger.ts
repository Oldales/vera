type LogLevel = "INFO" | "WARN" | "ERROR";
type LogInput = string | { message: string; className?: string };

/** Format a log line with optional class prefix matching the former winston console format. */
function formatLog(level: LogLevel, input: LogInput): string {
    const message = typeof input === "string" ? input : input.message;
    const className = typeof input === "string" ? undefined : input.className;
    return `${level}: ${className ? `[ ${className} ] ` : ""}${message}`;
}

const Logger = {
    info: (input: LogInput): void => console.log(formatLog("INFO", input)),
    warn: (input: LogInput): void => console.warn(formatLog("WARN", input)),
    error: (input: LogInput): void => console.error(formatLog("ERROR", input)),
};

/** Return a logger bound to `className` for scoped component diagnostics. */
export const getLogger = (className: string) => ({
    info: (message: string): void => Logger.info({ message, className }),
    warn: (message: string): void => Logger.warn({ message, className }),
    error: (message: string): void => Logger.error({ message, className }),
});

export default Logger;
