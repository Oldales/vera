package okhttp3

/** Only passed along by the shared files: what they ask of the web goes through VeraHttp */
class OkHttpClient

/** One request on its way, to be called off */
interface Call { fun cancel() }
