package com.notdxbi.dxbi.tv.phone.net

import android.content.Context
import com.notdxbi.dxbi.tv.BuildConfig
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import okhttp3.OkHttpClient
import java.io.File

/**
 * Acyclic networking DAG root for Vera's native Tier-1 HTTP clients, franchise/more-like engines,
 * addon client, and shared caches. Initialized per-[Application] via [get] or on pure JVM via [create].
 */
class VeraNet private constructor(
    val diskCache: VeraDiskCache?,
    val catalog: VeraCatalogClient,
    val tmdb: VeraTmdbClient,
    val tvdb: VeraTvdbClient,
    val franchises: VeraFranchiseResolver,
    val moreLike: VeraMoreLikeEngine,
    val about: VeraAboutClient,
    val skip: VeraSkipClient,
    val reviews: VeraReviewsClient,
    val avatars: VeraAvatarClient,
    val ageLookup: VeraAgeLookup,
    val addons: VeraAddonClient,
    /** Split IMDb series merged into the show they belong to (REV 205) */
    val seriesMerge: VeraSeriesMergeClient,
    /** Title details as last seen, for a page opened again */
    internal val metaKeep: VeraMetaKeep? = null,
    private val evictHttpCache: () -> Unit = VeraHttp::evictApiCache,
) {
    /** Clears key-bound in-memory caches when API keys change (TMDB, TVDB, MDBList, AI). */
    fun onKeysChanged() {
        tmdb.clearMemory()
        tvdb.clearMemory()
        moreLike.clearMemory()
        about.clearMemory()
        ageLookup.onKeysChanged()
    }

    /** Clears all in-memory, Tier-1 disk, and OkHttp API response caches on account switch or sign-out. */
    fun clearAccountCaches() {
        catalog.clearMemory()
        tmdb.clearMemory()
        tvdb.clearMemory()
        moreLike.clearMemory()
        about.clearMemory()
        skip.clearMemory()
        reviews.clearMemory()
        avatars.clearMemory()
        ageLookup.clearMemory()
        addons.clearMemory()
        seriesMerge.clearMemory()
        diskCache?.clear()
        metaKeep?.clear()
        evictHttpCache()
    }

    companion object {
        /**
         * Vera's descriptive User-Agent. Wikimedia's policy asks API clients to name themselves with a way to
         * reach them, and blocks generic ones such as OkHttp's: send [userAgentHeaders] to Wikimedia hosts.
         */
        val USER_AGENT: String = "Vera/${BuildConfig.VERSION_NAME} (Android; https://github.com/Oldales/vera)"

        /** [USER_AGENT] as request headers, plus [extra]. */
        fun userAgentHeaders(extra: Map<String, String> = emptyMap()): Map<String, String> =
            extra + ("User-Agent" to USER_AGENT)

        /**
         * Pure-JVM factory constructing the full acyclic [VeraNet] DAG without an Android [Context].
         */
        fun create(
            settings: () -> PluginSettings,
            diskCache: VeraDiskCache? = null,
            userAgent: String = USER_AGENT,
            clientOverride: OkHttpClient? = null,
            clock: () -> Long = System::currentTimeMillis,
            catalogBaseUrl: String = if (BuildConfig.IS_BETA) VeraCatalogClient.BETA_BASE_URL else VeraCatalogClient.PROD_BASE_URL,
            catalogOrigin: String = if (BuildConfig.IS_BETA) VeraCatalogClient.BETA_ORIGIN else VeraCatalogClient.PROD_ORIGIN,
            tmdbBaseUrl: String = "https://api.themoviedb.org/3",
            tmdbImageBase: String = "https://image.tmdb.org/t/p",
            tvdbBaseUrl: String = "https://api4.thetvdb.com/v4",
            cinemetaBaseUrl: String = "https://v3-cinemeta.strem.io",
            tvmazeBaseUrl: String = "https://api.tvmaze.com",
            anilistUrl: String = "https://graphql.anilist.co",
            moreDeadlineMs: Long = 12_000L,
            metaCache: VeraDiskCache? = null,
            evictHttpCache: () -> Unit = VeraHttp::evictApiCache,
        ): VeraNet {
            val catalog = VeraCatalogClient(
                diskCache = diskCache,
                baseUrl = catalogBaseUrl,
                origin = catalogOrigin,
                clientOverride = clientOverride,
                clock = clock,
            )
            val tmdb = VeraTmdbClient(
                settings = settings,
                diskCache = diskCache,
                baseUrl = tmdbBaseUrl,
                imageBase = tmdbImageBase,
                clientOverride = clientOverride,
                clock = clock,
            )
            val tvdb = VeraTvdbClient(
                settings = settings,
                diskCache = diskCache,
                baseUrl = tvdbBaseUrl,
                clientOverride = clientOverride,
                clock = clock,
            )
            val franchises = VeraFranchiseResolver(
                catalog = catalog,
                tvdb = tvdb,
                imageBase = tmdbImageBase,
                anilistUrl = anilistUrl,
                clientOverride = clientOverride,
            )
            val moreLike = VeraMoreLikeEngine(
                settings = settings,
                tmdb = tmdb,
                franchises = franchises,
                catalog = catalog,
                moreDeadlineMs = moreDeadlineMs,
                clock = clock,
            )
            val about = VeraAboutClient(
                settings = settings,
                tmdb = tmdb,
                tvdb = tvdb,
                diskCache = diskCache,
                cinemetaBase = cinemetaBaseUrl,
                tvmazeBase = tvmazeBaseUrl,
                imageBase = tmdbImageBase,
                anilistUrl = anilistUrl,
                clientOverride = clientOverride,
                clock = clock,
                catalog = catalog,
            )
            val skip = VeraSkipClient(
                settings = settings,
                diskCache = diskCache,
                clientOverride = clientOverride,
            )
            val reviews = VeraReviewsClient(
                settings = settings,
                diskCache = diskCache,
                kitsuToMal = skip::kitsuToMal,
                tmdbReviews = tmdb::lookupTmdbIdAndReviews,
                clientOverride = clientOverride,
                catalog = catalog,
            )
            val avatars = VeraAvatarClient(
                tvmazeBase = tvmazeBaseUrl,
                anilistUrl = anilistUrl,
                clientOverride = clientOverride,
                diskCache = diskCache,
            )
            val ageLookup = VeraAgeLookup(
                diskCache = diskCache,
                tmdbAgeLookup = tmdb::contentAge,
                cinemetaBase = cinemetaBaseUrl,
                clientOverride = clientOverride,
                userAgent = userAgent,
                hasTmdbKey = { settings().tmdbKey.isNotBlank() },
            )
            val addons = VeraAddonClient(
                ageLookup = ageLookup,
                clientOverride = clientOverride,
            )
            val seriesMerge = VeraSeriesMergeClient(
                diskCache = diskCache,
                fetchMeta = { list, id -> addons.fetchSeriesMetaLite(list, id) },
                search = { list, q -> addons.searchSeriesLite(list, q) },
                altName = { list, id, cine -> addons.fetchAltSeriesName(list, id, cine) },
            )
            return VeraNet(
                diskCache = diskCache,
                catalog = catalog,
                tmdb = tmdb,
                tvdb = tvdb,
                franchises = franchises,
                moreLike = moreLike,
                about = about,
                skip = skip,
                reviews = reviews,
                avatars = avatars,
                ageLookup = ageLookup,
                addons = addons,
                seriesMerge = seriesMerge,
                metaKeep = metaCache?.let(::VeraMetaKeep),
                evictHttpCache = evictHttpCache,
            )
        }

        @Volatile
        private var instance: VeraNet? = null

        fun get(context: Context): VeraNet {
            instance?.let { return it }
            return synchronized(this) {
                instance ?: run {
                    val app = context.applicationContext
                    VeraHttp.init(app)
                    create(
                        settings = { VeraPluginSettings.read(app) },
                        diskCache = VeraDiskCache(File(app.cacheDir, "vera-tier1")),
                        metaCache = VeraDiskCache(File(app.cacheDir, "vera-meta"), VeraMetaKeep.ENTRIES),
                        userAgent = VeraAgeLookup.wikidataUserAgent(com.notdxbi.dxbi.tv.BuildConfigVersion.name(app)),
                    ).also { instance = it }
                }
            }
        }
    }
}
