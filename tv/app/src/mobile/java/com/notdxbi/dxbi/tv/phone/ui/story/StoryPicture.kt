package com.notdxbi.dxbi.tv.phone.ui.story

import android.Manifest
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import com.notdxbi.dxbi.tv.phone.ui.Story
import com.notdxbi.dxbi.tv.phone.ui.StorySlide
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiAppearance
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.io.IOException

// A slide as a picture of 1080 × 1920, to share or to keep. It has no name of anyone on it.

private const val WIDTH = 1080
private const val HEIGHT = 1920
/** A picture that hasn't come by then is left out: its place has the slide's colour */
private const val WAIT_MS = 8_000L

/** Draws [slide] beside the screen, at the moment it says itself, with the pictures [pics] has for the screen */
internal suspend fun storyPicture(context: Context, story: Story, slide: StorySlide, clock: StatsClock, pics: StoryPics, own: LumiAppearance, photos: Map<String, String>, looks: Map<StorySlide, StoryLook>): Bitmap =
    withContext(Dispatchers.Default) {
        val parts = StoryParts(story, clock, StoryStage(WIDTH.toFloat(), HEIGHT.toFloat(), 0f, 0f), StoryPen(context, saves = true), pics, own, photos, looks, grow = 1f)
        val (art, wanted) = pics.asking { storyArt(parts, slide) }
        withTimeoutOrNull(WAIT_MS) { wanted.forEach { it.wait() } }
        Bitmap.createBitmap(WIDTH, HEIGHT, Bitmap.Config.ARGB_8888).also { picture ->
            StoryScene(listOf(art), calm = true).run {
                show(0, 0L)
                draw(Canvas(picture), 0L)
            }
        }
    }

private fun Bitmap.writeTo(file: File) = file.outputStream().use { if (!compress(Bitmap.CompressFormat.PNG, 100, it)) throw IOException("not written") }

private fun shareFolder(context: Context) = File(context.cacheDir, "story")

/** What was shared before: nothing reads it any more once the story is opened again */
internal suspend fun storyForget(context: Context) = withContext(Dispatchers.IO) { shareFolder(context).deleteRecursively() }

/** The picture as something another app may read, and Android's own list of those */
internal suspend fun storyShare(context: Context, picture: Bitmap, name: String) {
    val file = withContext(Dispatchers.IO) { File(shareFolder(context).apply { mkdirs() }, "$name.png").also(picture::writeTo) }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", file)
    val send = Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // (the list shows the picture itself with this)
    send.clipData = ClipData.newRawUri(null, uri)
    context.startActivity(Intent.createChooser(send, null))
}

/** Up to Android 9 an app needs the viewer's yes for the phone's own pictures */
internal fun storyMayKeep(context: Context): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ||
    context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED

/** Into the phone's own pictures, in an album "Vera" */
internal suspend fun storyKeep(context: Context, picture: Bitmap, name: String): Unit = withContext(Dispatchers.IO) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
        @Suppress("DEPRECATION")
        val folder = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "Vera").apply { mkdirs() }
        val file = generateSequence(0) { it + 1 }.map { File(folder, if (it == 0) "$name.png" else "$name ($it).png") }.first { !it.exists() }
        picture.writeTo(file)
        MediaScannerConnection.scanFile(context, arrayOf(file.path), arrayOf("image/png"), null)
        return@withContext
    }
    val resolver = context.contentResolver
    val about = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, "$name.png")
        put(MediaStore.Images.Media.MIME_TYPE, "image/png")
        put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Vera")
        put(MediaStore.Images.Media.IS_PENDING, 1)
    }
    val uri = resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), about) ?: throw IOException("no room for it")
    try {
        val out = resolver.openOutputStream(uri) ?: throw IOException("can't be written")
        out.use { if (!picture.compress(Bitmap.CompressFormat.PNG, 100, it)) throw IOException("not written") }
        resolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
    } catch (e: Exception) {
        resolver.delete(uri, null, null)
        throw e
    }
}
