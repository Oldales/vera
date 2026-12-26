package org.junit.rules

import java.io.File
import okio.FileSystem

/** Folders of a test's own, in the computer's temporary one (which clears itself) */
class TemporaryFolder {
    val root: File by lazy { File(File(FileSystem.SYSTEM_TEMPORARY_DIRECTORY.toString()), "vera-" + java.util.UUID.randomUUID()).also { it.mkdirs() } }
    fun newFolder(name: String = "folder"): File = File(root, name).also { it.mkdirs() }
}
