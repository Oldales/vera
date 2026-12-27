package java.io

import okio.FileSystem
import okio.Path
import okio.Path.Companion.toPath
import okio.SYSTEM
import standin.JCharset
import standin.JCharsets

/** A file or folder, with what the saved answers need (VeraDiskCache.kt). Like Java's, it answers false rather than fail */
class File private constructor(private val at: Path) {
    constructor(path: String) : this(path.toPath())
    constructor(parent: String, child: String) : this(parent.toPath() / child)
    constructor(parent: File, child: String) : this(parent.at / child)

    private val files = FileSystem.SYSTEM
    private val about get() = runCatching { files.metadataOrNull(at) }.getOrNull()

    val name: String get() = at.name
    val isFile: Boolean get() = about?.isRegularFile == true
    val isDirectory: Boolean get() = about?.isDirectory == true
    fun exists(): Boolean = about != null
    fun length(): Long = about?.size ?: 0L
    fun lastModified(): Long = about?.lastModifiedAtMillis ?: 0L
    fun setLastModified(ms: Long): Boolean = standin.setModified(at.toString(), ms)
    fun mkdirs(): Boolean = runCatching { files.createDirectories(at) }.isSuccess
    fun delete(): Boolean = exists() && runCatching { files.delete(at) }.isSuccess
    /** Over a file that's there already, in one step */
    fun renameTo(to: File): Boolean = runCatching { files.atomicMove(at, to.at) }.isSuccess
    fun listFiles(): Array<File>? = files.listOrNull(at)?.map(::File)?.toTypedArray()

    fun readBytes(): ByteArray = failing { files.read(at) { readByteArray() } }
    fun writeBytes(bytes: ByteArray) { failing { files.write(at) { write(bytes) } } }
    fun readText(@Suppress("UNUSED_PARAMETER") charset: JCharset = JCharsets.UTF_8): String = failing { files.read(at) { readUtf8() } }
    fun writeText(text: String, @Suppress("UNUSED_PARAMETER") charset: JCharset = JCharsets.UTF_8) { failing { files.write(at) { writeUtf8(text) } } }

    val path: String get() = at.toString()
    val absolutePath: String get() = path
    val canonicalPath: String get() = path
    override fun toString() = path

    private inline fun <T> failing(work: () -> T): T = try { work() } catch (e: okio.IOException) { throw IOException(e.message, e) }
}
