package java.io

open class IOException(message: String? = null, cause: Throwable? = null) : Exception(message, cause)
open class InterruptedIOException(message: String? = null) : IOException(message)
