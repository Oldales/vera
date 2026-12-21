# The page calls these through the JavaScript bridge
-keepclassmembers class com.notdxbi.dxbi.tv.Bridge {
    @android.webkit.JavascriptInterface <methods>;
}

# The torrent engine: libtorrent's Java side is called from its native code
# libtorrent4j JNI entrypoints, SWIG module init & the 3 C++->Java SWIG director callbacks
-keep,includedescriptorclasses class org.libtorrent4j.swig.libtorrent_jni {
    public static *** SwigDirector_*(...);
    private static native void swig_module_init();
}
-keepclasseswithmembernames,includedescriptorclasses class org.libtorrent4j.swig.libtorrent_jni {
    native <methods>;
}
-keep class org.libtorrent4j.swig.alert_notify_callback { *; }
-keep class org.libtorrent4j.swig.list_files_listener { *; }
-keep class org.libtorrent4j.swig.set_piece_hashes_listener { *; }
-keep class org.libtorrent4j.alerts.** { *; }
-dontwarn org.libtorrent4j.**
-keep class fi.iki.elonen.** { *; }

# The FFmpeg audio decoder: Media3 finds it by name and builds it by reflection
-keep class androidx.media3.decoder.ffmpeg.** { *; }
