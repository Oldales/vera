package com.notdxbi.dxbi.tv.phone.ui.shared

import android.graphics.Canvas
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection

/** Launch and Little Lumi draw in artwork units, with the origin at the belly.
 * Each surface owns its paths. The launch thread never touches a Compose view or shared paint. */
internal class LumiPortrait(
    look: LumiAppearance,
    widthDp: Float = 136f,
    body: LumiBodyPreset = look.body,
    glint: Color? = null,
) {
    // The uncustomised mark retains its contextual tints (e.g. the muted connection error).
    private val original = if (look.isDefault) {
        LumiArtwork(body.swatch.toArgb(), (glint ?: VeraTokens.BrandAmber).toArgb(), body.eyeInk.toArgb(), widthDp = widthDp)
    } else null
    private val stage = if (original == null) {
        LumiStageArt(look, 136f, 0f, 0f, 136f / widthDp, baseLine = 0f, body = body, glint = glint)
    } else null
    private val eyes = stage?.takeUnless { it.dotEyes }?.let { Eyes(look.eyeId, body, it.eyeRadius) }
    private val glasses = look.hasGlasses
    val halo = stage?.halo == true

    fun body(c: Canvas, p: LumiSpiralChoreo.Pose, timeS: Float, calm: Boolean, softness: Float = 1f) {
        if (stage != null) {
            stage.drawBodyPose(c, p, timeS, calm, softness)
        } else {
            original!!.drawSoftBody(
                c, 13f + p.bend, -81f + p.wickDy, p.puff, p.tipAlpha, false,
                p.round, p.drop, p.flick, softness,
            )
        }
    }

    /** Origin between the eyes. Closed lids and mood-specific expressions temporarily take
     * precedence, just as on the loading screens. The frames move with the whole face. */
    fun face(
        c: Canvas, p: LumiSpiralChoreo.Pose, settled: Float = 0f, concern: Float = 0f,
        curious: Boolean = false,
    ) {
        if (stage == null) {
            original!!.drawSoftFace(
                c, p.lids, p.joy, p.wonder, p.cheeks, p.gazeX,
                false, true, true, settled, concern, curious,
            )
            return
        }
        val save = c.save()
        c.translate(0f, -stage.eyeY)
        val closed = p.lids > .95f
        val expression = stage.simpleSmile || concern > 0f || settled > 0f
        stage.drawFacePose(
            c, p.cheeks, p.lids, p.joy, p.wonder, p.gazeX, false, settled, concern,
            curious, drawEyes = stage.dotEyes || closed, drawMouth = expression,
        )
        if (!closed) eyes?.draw(c, p)
        if (!expression) stage.drawSmile(c, p.joy > .5f)
        if (glasses) stage.drawGlasses(c)
        c.restoreToCount(save)
    }

    fun cheerGlasses(c: Canvas) {
        if (glasses && stage != null) {
            val save = c.save()
            c.translate(0f, -stage.eyeY)
            stage.drawGlasses(c)
            c.restoreToCount(save)
        }
    }

    fun star(c: Canvas) {
        if (stage != null) stage.drawStarShape(c) else original!!.drawStar(c)
    }

    // Adapt the native launch canvas to the exact same custom eye painter used by the stages.
    private class Eyes(private val eyeId: String, private val body: LumiBodyPreset, private val radius: Float) {
        private val scope = CanvasDrawScope()
        private val density = Density(1f)
        private val scratch = Path()
        private val left = Offset(-25f, -33f)
        private val right = Offset(25f, -33f)
        private val leftClip = Path().apply { addOval(Rect(left, radius)) }
        private val rightClip = Path().apply { addOval(Rect(right, radius)) }

        fun draw(c: Canvas, p: LumiSpiralChoreo.Pose) {
            scope.draw(density, LayoutDirection.Ltr, androidx.compose.ui.graphics.Canvas(c), Size(136f, 81f)) {
                val u = 136f / 320f
                for (side in -1..1 step 2) {
                    drawLumiModularEye(
                        eyeId, body, if (side < 0) left else right, radius,
                        if (side < 0) leftClip else rightClip, null, p.gazeX * 11f * u, p.gazeY * 8.5f * u,
                        p.lids, glisten = false, beamAlpha = 0f, u = u, lidStrokeW = 6.8f * u,
                        scratch = scratch, overheadRim = false,
                    )
                }
            }
        }
    }
}
