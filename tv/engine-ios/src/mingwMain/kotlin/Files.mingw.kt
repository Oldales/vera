package standin

import kotlinx.cinterop.alloc
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import platform.posix._utime64
import platform.posix.__utimbuf64

internal actual fun setModified(path: String, ms: Long): Boolean = memScoped {
    val times = alloc<__utimbuf64> { actime = ms / 1000; modtime = ms / 1000 }
    _utime64(path, times.ptr) == 0
}
