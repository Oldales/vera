package android.util;

/** Android's own only throws in unit tests, so what is written to the log would hide what is tested */
public final class Log {
    private Log() {}

    public static int v(String tag, String message) { return 0; }
    public static int v(String tag, String message, Throwable e) { return 0; }
    public static int d(String tag, String message) { return 0; }
    public static int d(String tag, String message, Throwable e) { return 0; }
    public static int i(String tag, String message) { return 0; }
    public static int i(String tag, String message, Throwable e) { return 0; }
    public static int w(String tag, String message) { return 0; }
    public static int w(String tag, String message, Throwable e) { return 0; }
    public static int w(String tag, Throwable e) { return 0; }
    public static int e(String tag, String message) { return 0; }
    public static int e(String tag, String message, Throwable e) { return 0; }
    public static int wtf(String tag, String message) { return 0; }
    public static int wtf(String tag, String message, Throwable e) { return 0; }
    public static int wtf(String tag, Throwable e) { return 0; }
    public static int println(int priority, String tag, String message) { return 0; }
    public static boolean isLoggable(String tag, int level) { return false; }
    public static String getStackTraceString(Throwable e) { return String.valueOf(e); }
}
