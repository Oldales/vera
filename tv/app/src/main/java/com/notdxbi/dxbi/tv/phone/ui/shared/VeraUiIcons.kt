package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathBuilder
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

/**
 * Vera's unified 24×24 rounded-stroke UI icon system (DESIGN.md §6).
 *
 * Matches the geometry and line weight of tools/icons/vera-icons.js (1.9dp stroke, round caps & joins):
 * - Navigation/tab active icons use a soft translucent fill (0.22 alpha) under the crisp stroke,
 *   echoing Vera's Mood icon aesthetic.
 * - UI and action icons stay stroke-only, reserving solid fills for optically centered Play/Pause,
 *   More dots, and active saved/liked marks.
 */
object VeraUiIcons {
    private const val STROKE = 1.9f
    private const val ACTIVE_FILL = 0.22f

    private fun strokeIcon(name: String, autoMirror: Boolean = false, build: ImageVector.Builder.() -> Unit): ImageVector =
        ImageVector.Builder(
            name = "Vera.$name",
            defaultWidth = 24.dp,
            defaultHeight = 24.dp,
            viewportWidth = 24f,
            viewportHeight = 24f,
            autoMirror = autoMirror,
        )
            .apply(build)
            .build()

    private fun ImageVector.Builder.s(
        width: Float = STROKE,
        block: PathBuilder.() -> Unit,
    ) = path(
        fill = null,
        stroke = SolidColor(Color.Black),
        strokeLineWidth = width,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
        pathBuilder = block,
    )

    private fun ImageVector.Builder.f(
        alpha: Float = 1f,
        block: PathBuilder.() -> Unit,
    ) = path(
        fill = SolidColor(Color.Black),
        fillAlpha = alpha,
        stroke = null,
        pathBuilder = block,
    )

    private fun PathBuilder.circle(cx: Float, cy: Float, r: Float) {
        moveTo(cx + r, cy)
        arcTo(r, r, 0f, isMoreThanHalf = true, isPositiveArc = false, cx - r, cy)
        arcTo(r, r, 0f, isMoreThanHalf = true, isPositiveArc = false, cx + r, cy)
        close()
    }

    private fun PathBuilder.roundRect(l: Float, t: Float, r: Float, b: Float, rad: Float) {
        moveTo(l + rad, t)
        lineTo(r - rad, t)
        quadTo(r, t, r, t + rad)
        lineTo(r, b - rad)
        quadTo(r, b, r - rad, b)
        lineTo(l + rad, b)
        quadTo(l, b, l, b - rad)
        lineTo(l, t + rad)
        quadTo(l, t, l + rad, t)
        close()
    }

    // ---- Navigation & Floating Tab Bar ----

    private fun PathBuilder.homeOutline() {
        moveTo(3.5f, 10.6f)
        lineTo(10.8f, 4.4f)
        quadTo(12f, 3.4f, 13.2f, 4.4f)
        lineTo(20.5f, 10.6f)
        moveTo(5.5f, 9.5f)
        lineTo(5.5f, 18.4f)
        quadTo(5.5f, 20f, 7.1f, 20f)
        lineTo(16.9f, 20f)
        quadTo(18.5f, 20f, 18.5f, 18.4f)
        lineTo(18.5f, 9.5f)
    }

    val HomeOff: ImageVector by lazy {
        strokeIcon("HomeOff") {
            s {
                homeOutline()
                moveTo(9.8f, 20f)
                lineTo(9.8f, 15.2f)
                quadTo(9.8f, 13.6f, 12f, 13.6f)
                quadTo(14.2f, 13.6f, 14.2f, 15.2f)
                lineTo(14.2f, 20f)
            }
        }
    }

    val HomeOn: ImageVector by lazy {
        strokeIcon("HomeOn") {
            f(ACTIVE_FILL) {
                moveTo(5.5f, 9.8f)
                lineTo(12f, 4.2f)
                lineTo(18.5f, 9.8f)
                lineTo(18.5f, 18.4f)
                quadTo(18.5f, 20f, 16.9f, 20f)
                lineTo(7.1f, 20f)
                quadTo(5.5f, 20f, 5.5f, 18.4f)
                close()
            }
            s {
                homeOutline()
                moveTo(9.8f, 20f)
                lineTo(9.8f, 15.2f)
                quadTo(9.8f, 13.6f, 12f, 13.6f)
                quadTo(14.2f, 13.6f, 14.2f, 15.2f)
                lineTo(14.2f, 20f)
            }
        }
    }

    val SearchIdle: ImageVector by lazy {
        strokeIcon("SearchIdle") {
            s {
                circle(10.8f, 10.8f, 6.8f)
                moveTo(20f, 20f)
                lineTo(15.8f, 15.8f)
            }
        }
    }

    val SearchActive: ImageVector by lazy {
        strokeIcon("SearchActive") {
            f(ACTIVE_FILL) { circle(10.8f, 10.8f, 6.8f) }
            s(2.0f) {
                circle(10.8f, 10.8f, 6.8f)
                moveTo(20f, 20f)
                lineTo(15.8f, 15.8f)
            }
        }
    }

    val Search: ImageVector get() = SearchIdle

    val LibraryOff: ImageVector by lazy {
        strokeIcon("LibraryOff") {
            s {
                roundRect(4f, 7.2f, 20f, 19.6f, 2.4f)
                moveTo(7.2f, 4.2f)
                lineTo(16.8f, 4.2f)
                moveTo(10.4f, 11.0f)
                lineTo(15.0f, 13.4f)
                lineTo(10.4f, 15.8f)
                close()
            }
        }
    }

    val LibraryOn: ImageVector by lazy {
        strokeIcon("LibraryOn") {
            f(ACTIVE_FILL) { roundRect(4f, 7.2f, 20f, 19.6f, 2.4f) }
            s {
                roundRect(4f, 7.2f, 20f, 19.6f, 2.4f)
                moveTo(7.2f, 4.2f)
                lineTo(16.8f, 4.2f)
            }
            f {
                moveTo(10.4f, 10.7f)
                lineTo(15.4f, 13.4f)
                lineTo(10.4f, 16.1f)
                close()
            }
        }
    }

    val AddonsOff: ImageVector by lazy {
        strokeIcon("AddonsOff") {
            s {
                roundRect(4f, 4f, 10.6f, 10.6f, 2f)
                roundRect(13.4f, 4f, 20f, 10.6f, 2f)
                roundRect(4f, 13.4f, 10.6f, 20f, 2f)
                roundRect(13.4f, 13.4f, 20f, 20f, 2f)
            }
        }
    }

    val AddonsOn: ImageVector by lazy {
        strokeIcon("AddonsOn") {
            f(ACTIVE_FILL) {
                roundRect(4f, 4f, 10.6f, 10.6f, 2f)
                roundRect(13.4f, 4f, 20f, 10.6f, 2f)
                roundRect(4f, 13.4f, 10.6f, 20f, 2f)
                roundRect(13.4f, 13.4f, 20f, 20f, 2f)
            }
            s {
                roundRect(4f, 4f, 10.6f, 10.6f, 2f)
                roundRect(13.4f, 4f, 20f, 10.6f, 2f)
                roundRect(4f, 13.4f, 10.6f, 20f, 2f)
                roundRect(13.4f, 13.4f, 20f, 20f, 2f)
            }
        }
    }

    val ProfileOff: ImageVector by lazy {
        strokeIcon("ProfileOff") {
            s {
                circle(12f, 8.2f, 3.8f)
                moveTo(5f, 19.6f)
                curveTo(5.6f, 15.8f, 8.3f, 14.4f, 12f, 14.4f)
                curveTo(15.7f, 14.4f, 18.4f, 15.8f, 19f, 19.6f)
            }
        }
    }

    val ProfileOn: ImageVector by lazy {
        strokeIcon("ProfileOn") {
            f(ACTIVE_FILL) {
                circle(12f, 8.2f, 3.8f)
                moveTo(5f, 19.6f)
                curveTo(5.6f, 15.8f, 8.3f, 14.4f, 12f, 14.4f)
                curveTo(15.7f, 14.4f, 18.4f, 15.8f, 19f, 19.6f)
                close()
            }
            s {
                circle(12f, 8.2f, 3.8f)
                moveTo(5f, 19.6f)
                curveTo(5.6f, 15.8f, 8.3f, 14.4f, 12f, 14.4f)
                curveTo(15.7f, 14.4f, 18.4f, 15.8f, 19f, 19.6f)
            }
        }
    }

    // ---- Directional & Navigation Controls ----

    val ArrowBack: ImageVector by lazy {
        strokeIcon("ArrowBack", autoMirror = true) {
            s {
                moveTo(19f, 12f)
                lineTo(5.5f, 12f)
                moveTo(11.5f, 6f)
                lineTo(5.5f, 12f)
                lineTo(11.5f, 18f)
            }
        }
    }

    val ChevronRight: ImageVector by lazy {
        strokeIcon("ChevronRight", autoMirror = true) {
            s {
                moveTo(9.2f, 6.2f)
                lineTo(15f, 12f)
                lineTo(9.2f, 17.8f)
            }
        }
    }

    val ChevronDown: ImageVector by lazy {
        strokeIcon("ChevronDown") {
            s {
                moveTo(6.2f, 9.2f)
                lineTo(12f, 15f)
                lineTo(17.8f, 9.2f)
            }
        }
    }

    val ChevronUp: ImageVector by lazy {
        strokeIcon("ChevronUp") {
            s {
                moveTo(6.2f, 14.8f)
                lineTo(12f, 9f)
                lineTo(17.8f, 14.8f)
            }
        }
    }

    val Close: ImageVector by lazy {
        strokeIcon("Close") {
            s {
                moveTo(17.8f, 6.2f)
                lineTo(6.2f, 17.8f)
                moveTo(6.2f, 6.2f)
                lineTo(17.8f, 17.8f)
            }
        }
    }

    val MoreVert: ImageVector by lazy {
        strokeIcon("MoreVert") {
            f {
                circle(12f, 5.5f, 1.65f)
                circle(12f, 12f, 1.65f)
                circle(12f, 18.5f, 1.65f)
            }
        }
    }

    // ---- Cinema & Playback Actions ----

    /** Optically centered rounded play triangle (nudged right inside circular containers). */
    val Play: ImageVector by lazy {
        strokeIcon("Play") {
            f {
                moveTo(8.2f, 5.8f)
                curveTo(8.2f, 4.9f, 9.15f, 4.35f, 9.95f, 4.82f)
                lineTo(19.2f, 11.0f)
                curveTo(19.95f, 11.45f, 19.95f, 12.55f, 19.2f, 13.0f)
                lineTo(9.95f, 19.18f)
                curveTo(9.15f, 19.65f, 8.2f, 19.1f, 8.2f, 18.2f)
                close()
            }
        }
    }

    val Pause: ImageVector by lazy {
        strokeIcon("Pause") {
            f {
                roundRect(6.4f, 5.2f, 10.2f, 18.8f, 1.4f)
                roundRect(13.8f, 5.2f, 17.6f, 18.8f, 1.4f)
            }
        }
    }

    val Replay: ImageVector by lazy {
        strokeIcon("Replay") {
            s {
                moveTo(4.8f, 12.2f)
                arcTo(7.2f, 7.2f, 0f, isMoreThanHalf = true, isPositiveArc = false, 7.1f, 6.9f)
                moveTo(6.8f, 4.2f)
                lineTo(6.6f, 7.6f)
                lineTo(10f, 7.6f)
            }
        }
    }

    val Refresh: ImageVector by lazy {
        strokeIcon("Refresh") {
            s {
                moveTo(19.4f, 12f)
                arcTo(7.4f, 7.4f, 0f, isMoreThanHalf = true, isPositiveArc = true, 17.1f, 6.7f)
                moveTo(17.4f, 4.2f)
                lineTo(17.6f, 7.5f)
                lineTo(14.3f, 7.5f)
            }
        }
    }

    /** Cinema screen + two viewer silhouettes underneath for Watch Party. */
    val WatchParty: ImageVector by lazy {
        strokeIcon("WatchParty") {
            s {
                roundRect(3.6f, 4.2f, 20.4f, 13.0f, 2.2f)
                moveTo(5.8f, 20.4f)
                quadTo(8.4f, 18.4f, 11.0f, 20.4f)
                moveTo(13.0f, 20.4f)
                quadTo(15.6f, 18.4f, 18.2f, 20.4f)
            }
            f {
                circle(8.4f, 16.4f, 1.35f)
                circle(15.6f, 16.4f, 1.35f)
            }
        }
    }

    val Streams: ImageVector by lazy {
        strokeIcon("Streams", autoMirror = true) {
            s {
                moveTo(4.5f, 6.5f)
                lineTo(19.5f, 6.5f)
                moveTo(4.5f, 12f)
                lineTo(19.5f, 12f)
                moveTo(4.5f, 17.5f)
                lineTo(14.5f, 17.5f)
            }
        }
    }

    val Download: ImageVector by lazy {
        strokeIcon("Download") {
            s {
                moveTo(12f, 4.2f)
                lineTo(12f, 15.2f)
                moveTo(7.6f, 11.2f)
                lineTo(12f, 15.6f)
                lineTo(16.4f, 11.2f)
                moveTo(4.8f, 19.2f)
                lineTo(19.2f, 19.2f)
            }
        }
    }

    /** Wi-Fi with a slash: a source that didn't load (Search, main quest phase 2) */
    val WifiOff: ImageVector by lazy {
        strokeIcon("WifiOff") {
            s {
                moveTo(2.8f, 9.2f)
                quadTo(12f, 1.4f, 21.2f, 9.2f)
                moveTo(6f, 12.6f)
                quadTo(12f, 7.6f, 18f, 12.6f)
                moveTo(9.1f, 15.9f)
                quadTo(12f, 13.7f, 14.9f, 15.9f)
                moveTo(4f, 4f)
                lineTo(20f, 20f)
            }
            f { circle(12f, 19.2f, 1.1f) }
        }
    }

    /** A Home row's Move up (ArrowDown turned over) */
    val ArrowUp: ImageVector by lazy {
        strokeIcon("ArrowUp") {
            s {
                moveTo(12f, 19f)
                lineTo(12f, 5.5f)
                moveTo(6.8f, 10.5f)
                lineTo(12f, 5.2f)
                lineTo(17.2f, 10.5f)
            }
        }
    }

    val ArrowDown: ImageVector by lazy {
        strokeIcon("ArrowDown") {
            s {
                moveTo(12f, 5f)
                lineTo(12f, 18.5f)
                moveTo(6.8f, 13.5f)
                lineTo(12f, 18.8f)
                lineTo(17.2f, 13.5f)
            }
        }
    }

    // ---- Library, Filter & Status ----

    private fun PathBuilder.bookmarkShape() {
        moveTo(6.4f, 4.6f)
        quadTo(6.4f, 3.6f, 7.6f, 3.6f)
        lineTo(16.4f, 3.6f)
        quadTo(17.6f, 3.6f, 17.6f, 4.6f)
        lineTo(17.6f, 20f)
        lineTo(12f, 16.4f)
        lineTo(6.4f, 20f)
        close()
    }

    val BookmarkOff: ImageVector by lazy {
        strokeIcon("BookmarkOff") { s { bookmarkShape() } }
    }

    val BookmarkOn: ImageVector by lazy {
        strokeIcon("BookmarkOn") {
            f { bookmarkShape() }
            s { bookmarkShape() }
        }
    }

    val Check: ImageVector by lazy {
        strokeIcon("Check") {
            s(2.0f) {
                moveTo(4.8f, 12.6f)
                lineTo(9.6f, 17.4f)
                lineTo(19.2f, 6.8f)
            }
        }
    }

    val CheckCircle: ImageVector by lazy {
        strokeIcon("CheckCircle") {
            s {
                circle(12f, 12f, 8.6f)
                moveTo(8.4f, 12.2f)
                lineTo(10.9f, 14.7f)
                lineTo(15.8f, 9.6f)
            }
        }
    }

    val DoneAll: ImageVector by lazy {
        strokeIcon("DoneAll") {
            s {
                moveTo(2.8f, 12.8f)
                lineTo(6.8f, 16.8f)
                lineTo(14.8f, 7.6f)
                moveTo(10.8f, 15.8f)
                lineTo(11.8f, 16.8f)
                lineTo(20.8f, 7.6f)
            }
        }
    }

    val Filter: ImageVector by lazy {
        strokeIcon("Filter") {
            s {
                moveTo(4.2f, 6.5f)
                lineTo(19.8f, 6.5f)
                moveTo(7.2f, 12f)
                lineTo(16.8f, 12f)
                moveTo(10.2f, 17.5f)
                lineTo(13.8f, 17.5f)
            }
        }
    }

    val Tune: ImageVector by lazy {
        strokeIcon("Tune") {
            s {
                moveTo(4f, 7.5f)
                lineTo(8.2f, 7.5f)
                moveTo(13.2f, 7.5f)
                lineTo(20f, 7.5f)
                circle(10.7f, 7.5f, 2.3f)
                moveTo(4f, 16.5f)
                lineTo(12.2f, 16.5f)
                moveTo(17.2f, 16.5f)
                lineTo(20f, 16.5f)
                circle(14.7f, 16.5f, 2.3f)
            }
        }
    }

    val Add: ImageVector by lazy {
        strokeIcon("Add") {
            s {
                moveTo(12f, 5f)
                lineTo(12f, 19f)
                moveTo(5f, 12f)
                lineTo(19f, 12f)
            }
        }
    }

    val Remove: ImageVector by lazy {
        strokeIcon("Remove") {
            s {
                moveTo(5f, 12f)
                lineTo(19f, 12f)
            }
        }
    }

    val Trash: ImageVector by lazy {
        strokeIcon("Trash") {
            s {
                moveTo(4.5f, 6.8f)
                lineTo(19.5f, 6.8f)
                moveTo(9.2f, 6.8f)
                lineTo(9.2f, 4.6f)
                quadTo(9.2f, 3.8f, 10f, 3.8f)
                lineTo(14f, 3.8f)
                quadTo(14.8f, 3.8f, 14.8f, 4.6f)
                lineTo(14.8f, 6.8f)
                moveTo(6.4f, 6.8f)
                lineTo(7.4f, 18.6f)
                quadTo(7.5f, 20f, 8.9f, 20f)
                lineTo(15.1f, 20f)
                quadTo(16.5f, 20f, 16.6f, 18.6f)
                lineTo(17.6f, 6.8f)
            }
        }
    }

    // ---- Social, Metadata & Settings ----

    val Info: ImageVector by lazy {
        strokeIcon("Info") {
            s {
                circle(12f, 12f, 8.6f)
                moveTo(12f, 11.4f)
                lineTo(12f, 15.8f)
            }
            f { circle(12f, 8.2f, 1.15f) }
        }
    }

    val Share: ImageVector by lazy {
        strokeIcon("Share") {
            s {
                circle(17.5f, 5.6f, 2.5f)
                circle(6.5f, 12f, 2.5f)
                circle(17.5f, 18.4f, 2.5f)
                moveTo(8.8f, 13.3f)
                lineTo(15.2f, 17.1f)
                moveTo(15.2f, 6.9f)
                lineTo(8.8f, 10.7f)
            }
        }
    }

    val Star: ImageVector by lazy {
        strokeIcon("Star") {
            f {
                moveTo(12f, 3.5f)
                lineTo(14.55f, 8.75f)
                lineTo(20.3f, 9.55f)
                lineTo(16.1f, 13.6f)
                lineTo(17.1f, 19.35f)
                lineTo(12f, 16.6f)
                lineTo(6.9f, 19.35f)
                lineTo(7.9f, 13.6f)
                lineTo(3.7f, 9.55f)
                lineTo(9.45f, 8.75f)
                close()
            }
        }
    }

    private fun PathBuilder.heartPath() {
        moveTo(12f, 19.8f)
        curveTo(12f, 19.8f, 4.4f, 15.2f, 4.4f, 9.6f)
        curveTo(4.4f, 6.7f, 6.6f, 4.8f, 9.1f, 4.8f)
        curveTo(10.6f, 4.8f, 11.5f, 5.6f, 12f, 6.5f)
        curveTo(12.5f, 5.6f, 13.4f, 4.8f, 14.9f, 4.8f)
        curveTo(17.4f, 4.8f, 19.6f, 6.7f, 19.6f, 9.6f)
        curveTo(19.6f, 15.2f, 12f, 19.8f, 12f, 19.8f)
        close()
    }

    val HeartOff: ImageVector by lazy {
        strokeIcon("HeartOff") { s { heartPath() } }
    }

    val HeartOn: ImageVector by lazy {
        strokeIcon("HeartOn") {
            f { heartPath() }
            s { heartPath() }
        }
    }

    private fun androidx.compose.ui.graphics.vector.PathBuilder.thumbUpPath() {
        moveTo(7.2f, 10.6f)
        lineTo(7.2f, 19.4f)
        lineTo(4.6f, 19.4f)
        quadTo(3.8f, 19.4f, 3.8f, 18.6f)
        lineTo(3.8f, 11.4f)
        quadTo(3.8f, 10.6f, 4.6f, 10.6f)
        close()
        moveTo(7.2f, 10.6f)
        lineTo(10.6f, 4.6f)
        quadTo(11.3f, 3.6f, 12.6f, 4.1f)
        quadTo(13.6f, 4.6f, 13.4f, 6.2f)
        lineTo(12.8f, 9.6f)
        lineTo(18.2f, 9.6f)
        quadTo(20.1f, 9.6f, 19.8f, 11.5f)
        lineTo(18.8f, 17.4f)
        quadTo(18.5f, 19.4f, 16.5f, 19.4f)
        lineTo(7.2f, 19.4f)
    }

    val ThumbUp: ImageVector by lazy {
        strokeIcon("ThumbUp") {
            s { thumbUpPath() }
        }
    }

    val ThumbUpOn: ImageVector by lazy {
        strokeIcon("ThumbUpOn") {
            f { thumbUpPath() }
            s { thumbUpPath() }
        }
    }

    val Eye: ImageVector by lazy {
        strokeIcon("Eye") {
            s {
                moveTo(2.8f, 12f)
                curveTo(5.2f, 7.6f, 8.4f, 6f, 12f, 6f)
                curveTo(15.6f, 6f, 18.8f, 7.6f, 21.2f, 12f)
                curveTo(18.8f, 16.4f, 15.6f, 18f, 12f, 18f)
                curveTo(8.4f, 18f, 5.2f, 16.4f, 2.8f, 12f)
                close()
                circle(12f, 12f, 2.8f)
            }
        }
    }

    val EyeOff: ImageVector by lazy {
        strokeIcon("EyeOff") {
            s {
                moveTo(3.6f, 3.6f)
                lineTo(20.4f, 20.4f)
                moveTo(9.8f, 6.3f)
                curveTo(10.5f, 6.1f, 11.2f, 6f, 12f, 6f)
                curveTo(15.6f, 6f, 18.8f, 7.6f, 21.2f, 12f)
                curveTo(20.3f, 13.6f, 19.2f, 14.9f, 17.9f, 15.9f)
                moveTo(6.1f, 8.1f)
                curveTo(4.8f, 9.1f, 3.7f, 10.4f, 2.8f, 12f)
                curveTo(5.2f, 16.4f, 8.4f, 18f, 12f, 18f)
                curveTo(13.2f, 18f, 14.4f, 17.8f, 15.4f, 17.4f)
            }
        }
    }

    val Settings: ImageVector by lazy {
        strokeIcon("Settings") {
            s {
                circle(12f, 12f, 3.1f)
                moveTo(12f, 3.6f)
                lineTo(12f, 5.6f)
                moveTo(12f, 18.4f)
                lineTo(12f, 20.4f)
                moveTo(3.6f, 12f)
                lineTo(5.6f, 12f)
                moveTo(18.4f, 12f)
                lineTo(20.4f, 12f)
                moveTo(6.1f, 6.1f)
                lineTo(7.5f, 7.5f)
                moveTo(16.5f, 16.5f)
                lineTo(17.9f, 17.9f)
                moveTo(17.9f, 6.1f)
                lineTo(16.5f, 7.5f)
                moveTo(7.5f, 16.5f)
                lineTo(6.1f, 17.9f)
                circle(12f, 12f, 6.4f)
            }
        }
    }

    /** A price tag: Library's categories */
    val Tag: ImageVector by lazy {
        strokeIcon("Tag") {
            s {
                moveTo(3.5f, 12.2f)
                lineTo(3.5f, 4.5f)
                arcTo(1f, 1f, 0f, isMoreThanHalf = false, isPositiveArc = true, 4.5f, 3.5f)
                lineTo(12.2f, 3.5f)
                lineTo(20.5f, 11.8f)
                arcTo(1.4f, 1.4f, 0f, isMoreThanHalf = false, isPositiveArc = true, 20.5f, 13.8f)
                lineTo(13.8f, 20.5f)
                arcTo(1.4f, 1.4f, 0f, isMoreThanHalf = false, isPositiveArc = true, 11.8f, 20.5f)
                close()
                circle(8f, 8f, 1.5f)
            }
        }
    }

    /** Four squares: Library ungrouped */
    val Squares: ImageVector by lazy {
        strokeIcon("Squares") {
            s {
                roundRect(4f, 4f, 10.5f, 10.5f, 1.2f)
                roundRect(13.5f, 4f, 20f, 10.5f, 1.2f)
                roundRect(4f, 13.5f, 10.5f, 20f, 1.2f)
                roundRect(13.5f, 13.5f, 20f, 20f, 1.2f)
            }
        }
    }

    /** A clock whose left half is dashed: Library grouped by watch status */
    val ClockDash: ImageVector by lazy {
        strokeIcon("ClockDash") {
            s {
                moveTo(12f, 3.5f)
                arcTo(8.5f, 8.5f, 0f, isMoreThanHalf = false, isPositiveArc = true, 12f, 20.5f)
                moveTo(12f, 7.5f)
                lineTo(12f, 12f)
                lineTo(15f, 14f)
                // (the mockup's dash 2.2 / gap 2.6 round the left half, as six short arcs)
                for (k in 0 until 6) {
                    val a0 = Math.toRadians(90.0 + k * 32.36)
                    val a1 = Math.toRadians(90.0 + k * 32.36 + 14.83)
                    moveTo(12f + 8.5f * kotlin.math.cos(a0).toFloat(), 12f + 8.5f * kotlin.math.sin(a0).toFloat())
                    arcTo(8.5f, 8.5f, 0f, isMoreThanHalf = false, isPositiveArc = true,
                        12f + 8.5f * kotlin.math.cos(a1).toFloat(), 12f + 8.5f * kotlin.math.sin(a1).toFloat())
                }
            }
        }
    }

    val Edit: ImageVector by lazy {
        strokeIcon("Edit") {
            s {
                moveTo(15.4f, 4.8f)
                lineTo(19.2f, 8.6f)
                lineTo(8.8f, 19f)
                lineTo(4.6f, 19.6f)
                lineTo(5.2f, 15.4f)
                close()
                moveTo(13.2f, 7f)
                lineTo(17f, 10.8f)
            }
        }
    }

    val Lock: ImageVector by lazy {
        strokeIcon("Lock") {
            s {
                roundRect(5.2f, 10.8f, 18.8f, 20f, 2.2f)
                moveTo(8.4f, 10.8f)
                lineTo(8.4f, 7.6f)
                arcTo(3.6f, 3.6f, 0f, isMoreThanHalf = false, isPositiveArc = true, 15.6f, 7.6f)
                lineTo(15.6f, 10.8f)
            }
        }
    }

    val Key: ImageVector by lazy {
        strokeIcon("Key") {
            s {
                circle(8f, 16f, 4.2f)
                moveTo(11f, 13f)
                lineTo(19.8f, 4.2f)
                moveTo(16.2f, 7.8f)
                lineTo(19.4f, 11f)
            }
        }
    }

    val Block: ImageVector by lazy {
        strokeIcon("Block") {
            s {
                circle(12f, 12f, 8.6f)
                moveTo(6.2f, 6.2f)
                lineTo(17.8f, 17.8f)
            }
        }
    }

    val Kids: ImageVector by lazy {
        strokeIcon("Kids") {
            s {
                circle(12f, 12f, 8.6f)
                moveTo(8.8f, 14.2f)
                quadTo(12f, 16.8f, 15.2f, 14.2f)
            }
            f {
                circle(9.2f, 10.2f, 1.15f)
                circle(14.8f, 10.2f, 1.15f)
            }
        }
    }

    val History: ImageVector by lazy {
        strokeIcon("History") {
            s {
                moveTo(4.4f, 12f)
                arcTo(7.6f, 7.6f, 0f, isMoreThanHalf = true, isPositiveArc = true, 6.7f, 17.4f)
                moveTo(12f, 7.8f)
                lineTo(12f, 12.2f)
                lineTo(15.2f, 14f)
            }
        }
    }

    val Theaters: ImageVector by lazy {
        strokeIcon("Theaters") {
            s {
                roundRect(3.8f, 4.6f, 20.2f, 19.4f, 2.2f)
                moveTo(7.4f, 4.6f)
                lineTo(7.4f, 19.4f)
                moveTo(16.6f, 4.6f)
                lineTo(16.6f, 19.4f)
                moveTo(3.8f, 12f)
                lineTo(20.2f, 12f)
            }
        }
    }

    val SignOut: ImageVector by lazy {
        strokeIcon("SignOut", autoMirror = true) {
            s {
                moveTo(10.5f, 4.6f)
                lineTo(6.2f, 4.6f)
                quadTo(4.6f, 4.6f, 4.6f, 6.2f)
                lineTo(4.6f, 17.8f)
                quadTo(4.6f, 19.4f, 6.2f, 19.4f)
                lineTo(10.5f, 19.4f)
                moveTo(15.2f, 8.4f)
                lineTo(19.4f, 12f)
                lineTo(15.2f, 15.6f)
                moveTo(19f, 12f)
                lineTo(9.8f, 12f)
            }
        }
    }

    // ---- Settings, Diagnostics, Media Types & Gestures ----

    val ErrorOutline: ImageVector by lazy {
        strokeIcon("ErrorOutline") {
            s {
                circle(12f, 12f, 8.6f)
                moveTo(12f, 8f)
                lineTo(12f, 12.6f)
            }
            f { circle(12f, 15.8f, 1.15f) }
        }
    }

    val Send: ImageVector by lazy {
        strokeIcon("Send", autoMirror = true) {
            s {
                moveTo(20.2f, 12f)
                lineTo(4.4f, 4.8f)
                lineTo(7.4f, 12f)
                lineTo(4.4f, 19.2f)
                close()
                moveTo(7.4f, 12f)
                lineTo(13.8f, 12f)
            }
        }
    }

    val BarChart: ImageVector by lazy {
        strokeIcon("BarChart") {
            s {
                moveTo(5.5f, 19f)
                lineTo(5.5f, 13.2f)
                moveTo(12f, 19f)
                lineTo(12f, 5.5f)
                moveTo(18.5f, 19f)
                lineTo(18.5f, 9.6f)
            }
        }
    }

    val BugReport: ImageVector by lazy {
        strokeIcon("BugReport") {
            s {
                roundRect(8f, 7.6f, 16f, 19.4f, 4f)
                moveTo(9.4f, 5f)
                lineTo(10.8f, 7.6f)
                moveTo(14.6f, 5f)
                lineTo(13.2f, 7.6f)
                moveTo(4.6f, 10.2f)
                lineTo(8f, 11.2f)
                moveTo(4.6f, 14.5f)
                lineTo(8f, 14.5f)
                moveTo(5.2f, 18.6f)
                lineTo(8.3f, 17.6f)
                moveTo(19.4f, 10.2f)
                lineTo(16f, 11.2f)
                moveTo(19.4f, 14.5f)
                lineTo(16f, 14.5f)
                moveTo(18.8f, 18.6f)
                lineTo(15.7f, 17.6f)
            }
        }
    }

    val Bolt: ImageVector by lazy {
        strokeIcon("Bolt") {
            s {
                moveTo(13.2f, 3.8f)
                lineTo(6.2f, 13.2f)
                lineTo(11.6f, 13.2f)
                lineTo(10.8f, 20.2f)
                lineTo(17.8f, 10.8f)
                lineTo(12.4f, 10.8f)
                close()
            }
        }
    }

    val DragHandle: ImageVector by lazy {
        strokeIcon("DragHandle") {
            s {
                moveTo(5f, 9.5f)
                lineTo(19f, 9.5f)
                moveTo(5f, 14.5f)
                lineTo(19f, 14.5f)
            }
        }
    }

    val MoveToTop: ImageVector by lazy {
        strokeIcon("MoveToTop") {
            s {
                moveTo(5.5f, 5.2f)
                lineTo(18.5f, 5.2f)
                moveTo(12f, 19.2f)
                lineTo(12f, 9.4f)
                moveTo(7.6f, 13.6f)
                lineTo(12f, 9.2f)
                lineTo(16.4f, 13.6f)
            }
        }
    }

    val FilterOff: ImageVector by lazy {
        strokeIcon("FilterOff") {
            s {
                moveTo(3.8f, 3.8f)
                lineTo(20.2f, 20.2f)
                moveTo(10.6f, 6.5f)
                lineTo(19.6f, 6.5f)
                moveTo(14.8f, 12f)
                lineTo(16.8f, 12f)
                moveTo(7.2f, 12f)
                lineTo(9.4f, 12f)
                moveTo(10.2f, 17.5f)
                lineTo(13.8f, 17.5f)
            }
        }
    }

    val NorthEast: ImageVector by lazy {
        strokeIcon("NorthEast", autoMirror = true) {
            s {
                moveTo(7f, 17f)
                lineTo(17f, 7f)
                moveTo(9.5f, 7f)
                lineTo(17f, 7f)
                lineTo(17f, 14.5f)
            }
        }
    }

    val Movie: ImageVector by lazy {
        strokeIcon("Movie") {
            s {
                roundRect(3.8f, 5.2f, 20.2f, 18.8f, 2.2f)
                moveTo(3.8f, 9.8f)
                lineTo(20.2f, 9.8f)
                moveTo(8.6f, 5.2f)
                lineTo(10.6f, 9.8f)
                moveTo(14.4f, 5.2f)
                lineTo(16.4f, 9.8f)
            }
        }
    }

    val Series: ImageVector by lazy {
        strokeIcon("Series") {
            s {
                roundRect(3.8f, 7.2f, 20.2f, 19.2f, 2.2f)
                moveTo(8.5f, 4.2f)
                lineTo(12f, 7.2f)
                lineTo(15.5f, 4.2f)
            }
        }
    }

    val AccountCircle: ImageVector by lazy {
        strokeIcon("AccountCircle") {
            s {
                circle(12f, 12f, 8.6f)
                circle(12f, 9.6f, 2.6f)
                moveTo(6.8f, 18.4f)
                curveTo(7.8f, 15.8f, 9.7f, 14.8f, 12f, 14.8f)
                curveTo(14.3f, 14.8f, 16.2f, 15.8f, 17.2f, 18.4f)
            }
        }
    }

    val Group: ImageVector by lazy {
        strokeIcon("Group") {
            s {
                circle(8.6f, 8.6f, 2.8f)
                moveTo(3.6f, 19.2f)
                curveTo(4.1f, 15.8f, 6.2f, 14.4f, 8.6f, 14.4f)
                curveTo(11.0f, 14.4f, 13.1f, 15.8f, 13.6f, 19.2f)
                circle(17.2f, 9.2f, 2.1f)
                moveTo(16.6f, 14.8f)
                curveTo(18.6f, 15.1f, 19.9f, 16.4f, 20.4f, 19.2f)
            }
        }
    }

    val Palette: ImageVector by lazy {
        strokeIcon("Palette") {
            s {
                moveTo(12f, 3.6f)
                curveTo(7.2f, 3.6f, 3.6f, 7.3f, 3.6f, 12f)
                curveTo(3.6f, 16.6f, 7.3f, 20.2f, 11.8f, 20.2f)
                curveTo(13.4f, 20.2f, 14.4f, 19.2f, 14.4f, 18f)
                curveTo(14.4f, 17.3f, 14.1f, 16.7f, 13.7f, 16.2f)
                curveTo(13.4f, 15.8f, 13.6f, 15.2f, 14.2f, 15.2f)
                lineTo(16.6f, 15.2f)
                curveTo(18.9f, 15.2f, 20.4f, 13.5f, 20.4f, 11.4f)
                curveTo(20.4f, 7f, 16.7f, 3.6f, 12f, 3.6f)
                close()
            }
            f {
                circle(8.2f, 10.4f, 1.15f)
                circle(11.4f, 7.6f, 1.15f)
                circle(15.6f, 8.8f, 1.15f)
            }
        }
    }

    val StreamWaves: ImageVector by lazy {
        strokeIcon("StreamWaves") {
            f { circle(12f, 12f, 1.8f) }
            s {
                moveTo(8.2f, 8.2f)
                arcTo(5.4f, 5.4f, 0f, isMoreThanHalf = false, isPositiveArc = false, 8.2f, 15.8f)
                moveTo(15.8f, 8.2f)
                arcTo(5.4f, 5.4f, 0f, isMoreThanHalf = false, isPositiveArc = true, 15.8f, 15.8f)
                moveTo(5.4f, 5.4f)
                arcTo(9.3f, 9.3f, 0f, isMoreThanHalf = false, isPositiveArc = false, 5.4f, 18.6f)
                moveTo(18.6f, 5.4f)
                arcTo(9.3f, 9.3f, 0f, isMoreThanHalf = false, isPositiveArc = true, 18.6f, 18.6f)
            }
        }
    }

    val PlayCircle: ImageVector by lazy {
        strokeIcon("PlayCircle") {
            s { circle(12f, 12f, 8.6f) }
            f {
                moveTo(10.3f, 8.7f)
                lineTo(16.2f, 12f)
                lineTo(10.3f, 15.3f)
                close()
            }
        }
    }

    val SkipNext: ImageVector by lazy {
        strokeIcon("SkipNext") {
            f {
                moveTo(6.2f, 6.8f)
                lineTo(14.8f, 12f)
                lineTo(6.2f, 17.2f)
                close()
            }
            s {
                moveTo(17.8f, 6.4f)
                lineTo(17.8f, 17.6f)
            }
        }
    }

    val Subtitles: ImageVector by lazy {
        strokeIcon("Subtitles") {
            s {
                roundRect(3.6f, 5.4f, 20.4f, 18.6f, 2.2f)
                moveTo(7.2f, 13.6f)
                lineTo(12.2f, 13.6f)
                moveTo(15.2f, 13.6f)
                lineTo(16.8f, 13.6f)
                moveTo(7.2f, 16.2f)
                lineTo(9.6f, 16.2f)
                moveTo(12.4f, 16.2f)
                lineTo(16.8f, 16.2f)
            }
        }
    }

    val Brightness: ImageVector by lazy {
        strokeIcon("Brightness") {
            s {
                circle(12f, 12f, 3.6f)
                moveTo(12f, 4.2f)
                lineTo(12f, 5.8f)
                moveTo(12f, 18.2f)
                lineTo(12f, 19.8f)
                moveTo(4.2f, 12f)
                lineTo(5.8f, 12f)
                moveTo(18.2f, 12f)
                lineTo(19.8f, 12f)
                moveTo(6.5f, 6.5f)
                lineTo(7.7f, 7.7f)
                moveTo(16.3f, 16.3f)
                lineTo(17.5f, 17.5f)
                moveTo(17.5f, 6.5f)
                lineTo(16.3f, 7.7f)
                moveTo(7.7f, 16.3f)
                lineTo(6.5f, 17.5f)
            }
        }
    }

    val VolumeUp: ImageVector by lazy {
        strokeIcon("VolumeUp", autoMirror = true) {
            s {
                moveTo(4.6f, 9.6f)
                lineTo(8.2f, 9.6f)
                lineTo(12.8f, 5.8f)
                lineTo(12.8f, 18.2f)
                lineTo(8.2f, 14.4f)
                lineTo(4.6f, 14.4f)
                close()
                moveTo(16.2f, 9.2f)
                arcTo(4f, 4f, 0f, isMoreThanHalf = false, isPositiveArc = true, 16.2f, 14.8f)
                moveTo(18.6f, 6.8f)
                arcTo(7.4f, 7.4f, 0f, isMoreThanHalf = false, isPositiveArc = true, 18.6f, 17.2f)
            }
        }
    }

    val VolumeOff: ImageVector by lazy {
        strokeIcon("VolumeOff", autoMirror = true) {
            s {
                moveTo(4.6f, 9.6f)
                lineTo(8.2f, 9.6f)
                lineTo(12.8f, 5.8f)
                lineTo(12.8f, 18.2f)
                lineTo(8.2f, 14.4f)
                lineTo(4.6f, 14.4f)
                close()
                moveTo(16.2f, 9.4f)
                lineTo(20.4f, 14.6f)
                moveTo(20.4f, 9.4f)
                lineTo(16.2f, 14.6f)
            }
        }
    }

    /** A TV this phone casts to: the screen with waves in its corner, its picture filled as it plays */
    val Casting: ImageVector by lazy {
        strokeIcon("Casting") {
            s {
                moveTo(3.5f, 8.5f)
                verticalLineTo(7.2f)
                curveTo(3.5f, 5.9f, 4.5f, 5f, 5.8f, 5f)
                horizontalLineTo(18.2f)
                curveTo(19.5f, 5f, 20.5f, 5.9f, 20.5f, 7.2f)
                verticalLineTo(16.8f)
                curveTo(20.5f, 18.1f, 19.5f, 19f, 18.2f, 19f)
                horizontalLineTo(14.5f)
                moveTo(3.5f, 19f)
                horizontalLineTo(3.52f)
                moveTo(3.5f, 15.6f)
                arcTo(3.4f, 3.4f, 0f, isMoreThanHalf = false, isPositiveArc = true, 6.9f, 19f)
                moveTo(3.5f, 12.2f)
                arcTo(6.8f, 6.8f, 0f, isMoreThanHalf = false, isPositiveArc = true, 10.3f, 19f)
            }
            f(0.92f) {
                moveTo(6.2f, 7.6f)
                horizontalLineTo(17.8f)
                verticalLineTo(16.4f)
                horizontalLineTo(13.4f)
                curveTo(12.7f, 12.4f, 9.7f, 9.5f, 6.2f, 8.8f)
                close()
            }
        }
    }

    /** This phone, as the place to watch */
    val Phone: ImageVector by lazy {
        strokeIcon("Phone") {
            s {
                roundRect(6.8f, 3.5f, 17.2f, 20.5f, 2.2f)
                moveTo(10.4f, 17.4f)
                lineTo(13.6f, 17.4f)
            }
        }
    }

    /** Clockwise skip arc with crisp "10" inside so it stays distinct from Refresh. */
    val Forward10: ImageVector by lazy {
        strokeIcon("Forward10") {
            s {
                moveTo(19.6f, 12.6f)
                arcTo(7.6f, 7.6f, 0f, isMoreThanHalf = true, isPositiveArc = true, 16.6f, 6.5f)
                moveTo(16.8f, 3.8f)
                lineTo(17.2f, 7.1f)
                lineTo(13.9f, 7.2f)
            }
            s(1.45f) {
                // "1"
                moveTo(9.4f, 10.6f)
                lineTo(9.4f, 15.4f)
                moveTo(8.3f, 11.4f)
                lineTo(9.4f, 10.6f)
                // "0"
                roundRect(12.2f, 10.6f, 15.2f, 15.4f, 1.4f)
            }
        }
    }

    val SwapHoriz: ImageVector by lazy {
        strokeIcon("SwapHoriz") {
            s {
                moveTo(5f, 8.6f)
                lineTo(19f, 8.6f)
                moveTo(15.4f, 5.2f)
                lineTo(19f, 8.6f)
                lineTo(15.4f, 12f)
                moveTo(19f, 15.4f)
                lineTo(5f, 15.4f)
                moveTo(8.6f, 12f)
                lineTo(5f, 15.4f)
                lineTo(8.6f, 18.8f)
            }
        }
    }

    val Speed: ImageVector by lazy {
        strokeIcon("Speed") {
            s {
                moveTo(4.8f, 16.8f)
                arcTo(8.2f, 8.2f, 0f, isMoreThanHalf = true, isPositiveArc = true, 19.2f, 16.8f)
                moveTo(12f, 14.2f)
                lineTo(16.2f, 9.4f)
            }
            f { circle(12f, 14.4f, 1.5f) }
        }
    }

    val ZoomOutMap: ImageVector by lazy {
        strokeIcon("ZoomOutMap") {
            s {
                moveTo(9f, 5f)
                lineTo(5f, 5f)
                lineTo(5f, 9f)
                moveTo(5f, 5f)
                lineTo(9.4f, 9.4f)
                moveTo(15f, 5f)
                lineTo(19f, 5f)
                lineTo(19f, 9f)
                moveTo(19f, 5f)
                lineTo(14.6f, 9.4f)
                moveTo(9f, 19f)
                lineTo(5f, 19f)
                lineTo(5f, 15f)
                moveTo(5f, 19f)
                lineTo(9.4f, 14.6f)
                moveTo(15f, 19f)
                lineTo(19f, 19f)
                lineTo(19f, 15f)
                moveTo(19f, 19f)
                lineTo(14.6f, 14.6f)
            }
        }
    }

    // ── Player HUD ────────────────────────────────────────────────────────────────────────────

    val LockOpen: ImageVector by lazy {
        strokeIcon("LockOpen") {
            s {
                roundRect(5.2f, 10.8f, 18.8f, 20f, 2.2f)
                moveTo(8.4f, 10.8f)
                lineTo(8.4f, 7.2f)
                arcTo(3.6f, 3.6f, 0f, isMoreThanHalf = false, isPositiveArc = true, 15.12f, 5.4f)
            }
        }
    }

    /** Counter-clockwise skip arc with crisp "10" inside, paired with Forward10. */
    val Replay10: ImageVector by lazy {
        strokeIcon("Replay10") {
            s {
                moveTo(4.4f, 12.6f)
                arcTo(7.6f, 7.6f, 0f, isMoreThanHalf = true, isPositiveArc = false, 7.4f, 6.5f)
                moveTo(7.2f, 3.8f)
                lineTo(6.8f, 7.1f)
                lineTo(10.1f, 7.2f)
            }
            s(1.45f) {
                // "1"
                moveTo(9.4f, 10.6f)
                lineTo(9.4f, 15.4f)
                moveTo(8.3f, 11.4f)
                lineTo(9.4f, 10.6f)
                // "0"
                roundRect(12.2f, 10.6f, 15.2f, 15.4f, 1.4f)
            }
        }
    }

    val SubtitlesOff: ImageVector by lazy {
        strokeIcon("SubtitlesOff") {
            s {
                roundRect(3.6f, 5.4f, 20.4f, 18.6f, 2.2f)
                moveTo(7.2f, 13.2f)
                lineTo(9.4f, 13.2f)
                moveTo(7.2f, 15.8f)
                lineTo(11.6f, 15.8f)
                moveTo(3.6f, 3.6f)
                lineTo(20.4f, 20.4f)
            }
        }
    }

    val Fullscreen: ImageVector by lazy {
        strokeIcon("Fullscreen") {
            s {
                moveTo(4.8f, 9.2f)
                lineTo(4.8f, 4.8f)
                lineTo(9.2f, 4.8f)
                moveTo(14.8f, 4.8f)
                lineTo(19.2f, 4.8f)
                lineTo(19.2f, 9.2f)
                moveTo(4.8f, 14.8f)
                lineTo(4.8f, 19.2f)
                lineTo(9.2f, 19.2f)
                moveTo(14.8f, 19.2f)
                lineTo(19.2f, 19.2f)
                lineTo(19.2f, 14.8f)
            }
        }
    }

    val FullscreenExit: ImageVector by lazy {
        strokeIcon("FullscreenExit") {
            s {
                moveTo(4.8f, 9.2f)
                lineTo(9.2f, 9.2f)
                lineTo(9.2f, 4.8f)
                moveTo(14.8f, 4.8f)
                lineTo(14.8f, 9.2f)
                lineTo(19.2f, 9.2f)
                moveTo(4.8f, 14.8f)
                lineTo(9.2f, 14.8f)
                lineTo(9.2f, 19.2f)
                moveTo(14.8f, 19.2f)
                lineTo(14.8f, 14.8f)
                lineTo(19.2f, 14.8f)
            }
        }
    }

    val AudioTrack: ImageVector by lazy {
        strokeIcon("AudioTrack", autoMirror = true) {
            s {
                circle(9.2f, 8.6f, 3.2f)
                moveTo(3.8f, 19.4f)
                curveTo(3.8f, 14f, 14.6f, 14f, 14.6f, 19.4f)
                moveTo(15.6f, 6.6f)
                arcTo(2.6f, 2.6f, 0f, isMoreThanHalf = false, isPositiveArc = true, 15.6f, 10.6f)
                moveTo(18f, 4.4f)
                arcTo(5.6f, 5.6f, 0f, isMoreThanHalf = false, isPositiveArc = true, 18f, 12.8f)
            }
        }
    }

    val HighQuality: ImageVector by lazy {
        strokeIcon("HighQuality") {
            s {
                roundRect(3.6f, 5.4f, 20.4f, 18.6f, 2.2f)
            }
            s(1.45f) {
                // "H"
                moveTo(6.9f, 9.2f)
                lineTo(6.9f, 14.8f)
                moveTo(10.3f, 9.2f)
                lineTo(10.3f, 14.8f)
                moveTo(6.9f, 12f)
                lineTo(10.3f, 12f)
                // "D"
                moveTo(13.1f, 9.2f)
                lineTo(14.7f, 9.2f)
                arcTo(2.4f, 2.8f, 0f, isMoreThanHalf = false, isPositiveArc = true, 14.7f, 14.8f)
                lineTo(13.1f, 14.8f)
                close()
            }
        }
    }

    val AspectRatio: ImageVector by lazy {
        strokeIcon("AspectRatio") {
            s {
                roundRect(3.6f, 5.4f, 20.4f, 18.6f, 2.2f)
                moveTo(13.8f, 8.8f)
                lineTo(16.8f, 8.8f)
                lineTo(16.8f, 11.8f)
                moveTo(10.2f, 15.2f)
                lineTo(7.2f, 15.2f)
                lineTo(7.2f, 12.2f)
            }
        }
    }

    val OpenInNew: ImageVector by lazy {
        strokeIcon("OpenInNew", autoMirror = true) {
            s {
                moveTo(11.2f, 5.2f)
                lineTo(6.8f, 5.2f)
                quadTo(5.2f, 5.2f, 5.2f, 6.8f)
                lineTo(5.2f, 17.2f)
                quadTo(5.2f, 18.8f, 6.8f, 18.8f)
                lineTo(17.2f, 18.8f)
                quadTo(18.8f, 18.8f, 18.8f, 17.2f)
                lineTo(18.8f, 12.8f)
                moveTo(14.4f, 5.2f)
                lineTo(18.8f, 5.2f)
                lineTo(18.8f, 9.6f)
                moveTo(18.8f, 5.2f)
                lineTo(10.8f, 13.2f)
            }
        }
    }

    val Chapters: ImageVector by lazy {
        strokeIcon("Chapters") {
            s {
                moveTo(8.5f, 6.5f)
                lineTo(19.5f, 6.5f)
                moveTo(8.5f, 12f)
                lineTo(19.5f, 12f)
                moveTo(8.5f, 17.5f)
                lineTo(19.5f, 17.5f)
            }
            f {
                circle(4.8f, 6.5f, 1.15f)
                circle(4.8f, 12f, 1.15f)
                circle(4.8f, 17.5f, 1.15f)
            }
        }
    }
}
