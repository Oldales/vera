package java.io

import okio.FileSystem
import okio.Path
import okio.Path.Companion.toPath
import okio.SYSTEM
import standin.JCharset

/** A file or folder, with what the saved answers need (VeraDiskCache.kt). Like Java's, it answers false rather than fail */
class File private constructor(private val path: Path) {
    constructor(path: String) : this(path.toPath())
    constructor(parent: File, child: String) : this(parent.path / child)

    private val files = FileSystem.SYSTEM
    private val about get() = runCatching { files.metadataOrNull(path) }.getOrNull()

    val name: String get() = path.name
    val isFile: Boolean get() = about?.isRegularFile == true
    fun exists(): Boolean = about != null
    fun lastModified(): Long = about?.lastModifiedAtMillis ?: 0L
    fun setLastModified(ms: Long): Boolean = standin.setModified(path.toString(), ms)
    fun mkdirs(): Boolean = runCatching { files.createDirectories(path) }.isSuccess
    fun delete(): Boolean = exists() && runCatching { files.delete(path) }.isSuccess
    /** Over a file that's there already, in one step */
    fun renameTo(to: File): Boolean = runCatching { files.atomicMove(path, to.path) }.isSuccess
    fun listFiles(): Array<File>? = files.listOrNull(path)?.map(::File)?.toTypedArray()

    fun readBytes(): ByteArray = failing { files.read(path) { readByteArray() } }
    fun writeBytes(bytes: ByteArray) { failing { files.write(path) { write(bytes) } } }
    fun readText(@Suppress("UNUSED_PARAMETER") charset: JCharset): String = failing { files.read(path) { readUtf8() } }
    fun writeText(text: String, @Suppress("UNUSED_PARAMETER") charset: JCharset) { failing { files.write(path) { writeUtf8(text) } } }

    override fun toString() = path.toString()

    private inline fun <T> failing(work: () -> T): T = try { work() } catch (e: okio.IOException) { throw IOException(e.message, e) }
}
