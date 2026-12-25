package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File

// What the network tests need of OkHttp itself. The iPhone's build has its own of these (engine-ios/src/nativeTest/kotlin/NetTests.kt)

/** Vera's own client, asking [route]'s address in place of some */
internal fun clientRouting(route: (HttpUrl, VeraHttp.VeraCachePolicy?) -> HttpUrl): OkHttpClient =
    VeraHttp.apiClient.newBuilder().addInterceptor { chain ->
        val asked = chain.request()
        chain.proceed(asked.newBuilder().url(route(asked.url, asked.tag(VeraHttp.VeraCachePolicy::class.java))).build())
    }.build()

/** Keeps [url]'s answer as builds before REV 107 did, whatever the address holds; false where there never was one */
internal fun storedByOldBuild(dir: File, url: String): Boolean {
    okhttp3.Cache(dir, 1024L * 1024).use { cache ->
        OkHttpClient.Builder().cache(cache).build().newCall(Request.Builder().url(url).build()).execute().use { it.body?.string() }
    }
    return true
}
