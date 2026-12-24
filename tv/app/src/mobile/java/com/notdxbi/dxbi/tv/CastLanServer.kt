package com.notdxbi.dxbi.tv

import android.content.Context
import android.net.wifi.WifiManager
import android.os.PowerManager
import com.notdxbi.dxbi.tv.playback.CastRelayPlan
import fi.iki.elonen.NanoHTTPD
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Shared local-LAN HTTP server base for casting ([CastRelay] and [CastSubtitleServer]):
 * - 128-bit random hex secret in the URL path (`/<secret>/...`)
 * - CORS (`*`), Private-Network (`true`), and `Cache-Control: no-store` headers on every response
 * - Wi-Fi/LAN IPv4 address selection via [CastRelayPlan.address], excluding VPN and Tailscale
 */
abstract class CastLanServer(
    val address: Inet4Address,
    port: Int = 0,
    val secret: String = newSecret(),
) : NanoHTTPD(address.hostAddress, port) {

    val baseUrl: String
        get() = "http://${address.hostAddress}:$listeningPort/$secret"

    fun url(path: String): String = "$baseUrl/$path"

    /** Called for any request whose path starts with `/<secret>/`. */
    protected open fun onAuthorized(path: String, session: IHTTPSession) {}

    /** Handles authorized `GET` and `HEAD` requests for the relative [path] after `/<secret>/`. */
    protected abstract fun handle(path: String, session: IHTTPSession): Response

    /** NanoHTTPD's auto-gzip writes a 20-byte body on HEAD responses and breaks HTTP/1.1 keep-alive. */
    override fun useGzipWhenAccepted(r: Response): Boolean = false

    override fun serve(session: IHTTPSession): Response {
        val path = session.uri.removePrefix("/$secret/").takeIf { it != session.uri }
        val answer = when {
            path == null -> plain(Response.Status.FORBIDDEN)
            session.method == Method.OPTIONS -> plain(Response.Status.OK)
            session.method != Method.GET && session.method != Method.HEAD -> plain(Response.Status.METHOD_NOT_ALLOWED)
            else -> handle(path, session)
        }
        if (path != null) onAuthorized(path, session)
        return withCorsHeaders(answer)
    }

    protected fun plain(status: Response.IStatus): Response =
        newFixedLengthResponse(status, MIME_PLAINTEXT, "")

    companion object {
        private val HEX = "0123456789abcdef".toCharArray()

        /** 128-bit random lowercase hex path secret (32 characters, locale-independent). */
        fun newSecret(): String {
            val bytes = ByteArray(16).also(SecureRandom()::nextBytes)
            val chars = CharArray(32)
            for (i in bytes.indices) {
                val b = bytes[i].toInt() and 0xff
                chars[i * 2] = HEX[b ushr 4]
                chars[i * 2 + 1] = HEX[b and 0x0f]
            }
            return String(chars)
        }

        fun withCorsHeaders(response: Response): Response = response.apply {
            addHeader("Access-Control-Allow-Origin", "*")
            addHeader("Access-Control-Allow-Headers", "*")
            addHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
            addHeader("Access-Control-Allow-Private-Network", "true")
            addHeader("Cache-Control", "no-store")
        }

        /** Picks this phone's Wi-Fi/LAN IPv4 address for [tv], excluding loopback, VPN and Tailscale. */
        fun lanAddress(tv: Inet4Address? = null): Inet4Address? =
            CastRelayPlan.address(lanAddresses(), tv)

        fun lanAddresses(): List<Pair<Inet4Address, Int>> =
            NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
                .filter { CastRelayPlan.usableInterface(it.name, it.isUp, it.isLoopback, it.isPointToPoint) }
                .sortedBy { CastRelayPlan.interfacePriority(it.name) }
                .flatMap { iface ->
                    iface.interfaceAddresses.mapNotNull { a ->
                        (a.address as? Inet4Address)?.let { it to a.networkPrefixLength.toInt() }
                    }
                }
    }
}

/** Wake and Wi-Fi locks, held only while the phone sends the TV its video ([CastService] runs for every cast) */
class CastKeepAwake private constructor(
    private val wake: PowerManager.WakeLock,
    private val wifi: WifiManager.WifiLock?,
) {
    private val released = AtomicBoolean(false)

    fun release() {
        if (!released.compareAndSet(false, true)) return
        runCatching { wake.release() }
        runCatching { wifi?.release() }
    }

    companion object {
        fun acquire(context: Context): CastKeepAwake {
            val app = context.applicationContext
            val wake = (app.getSystemService(Context.POWER_SERVICE) as PowerManager)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "vera:cast")
                .apply { setReferenceCounted(false); acquire(TimeUnit.HOURS.toMillis(8)) }
            @Suppress("DEPRECATION")
            val wifi = (app.getSystemService(Context.WIFI_SERVICE) as? WifiManager)
                ?.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "vera:cast")
                ?.apply { setReferenceCounted(false); acquire() }
            return CastKeepAwake(wake, wifi)
        }
    }
}
