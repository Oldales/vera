package standin

import kotlinx.cinterop.alloc
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import platform.posix.utimbuf
import platform.posix.utime

internal actual fun setModified(path: String, ms: Long): Boolean = memScoped {
    val times = alloc<utimbuf> { actime = ms / 1000; modtime = ms / 1000 }
    utime(path, times.ptr) == 0
}
