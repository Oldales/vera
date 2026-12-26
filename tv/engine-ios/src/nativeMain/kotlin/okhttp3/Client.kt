package okhttp3

import com.notdxbi.dxbi.tv.diagnostics.VeraWire

/** What the shared files pass along to VeraHttp. The app gives none; a test's own can have its own way out, and keeps nothing unless it says so */
class OkHttpClient(internal val wire: VeraWire? = null, internal val keeps: Boolean = false) {
    companion object
}

/** One request on its way, to be called off */
interface Call { fun cancel() }
