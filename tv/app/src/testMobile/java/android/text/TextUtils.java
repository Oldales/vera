package android.text;

/** The one piece of Android that Media3 needs to name a track's language: unit tests run without Android's own */
public final class TextUtils {
    private TextUtils() {}

    public static boolean isEmpty(CharSequence text) { return text == null || text.length() == 0; }

    public static boolean equals(CharSequence a, CharSequence b) {
        return a == b || (a != null && b != null && a.toString().contentEquals(b));
    }
}
