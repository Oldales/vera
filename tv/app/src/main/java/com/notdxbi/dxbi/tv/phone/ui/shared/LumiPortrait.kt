package com.notdxbi.dxbi.tv.phone.ui.shared

import android.graphics.Canvas
import androidx.compose.ui.graphics.Color

/** Launch and Little Lumi draw in artwork units, with the origin at the belly.
 * Each surface owns its paths. The launch thread never touches a Compose view or shared paint. */
internal class LumiPortrait(
    look: LumiAppearance,
    widthDp: Float = 136f,
    body: LumiBodyPreset = look.body,
    glint: Color? = null,
) {
    private val stage = LumiStageArt(look, 136f, 0f, 0f, 136f / widthDp, baseLine = 0f, body = body, glint = glint)
    private val glasses = look.hasGlasses

    /** [worn]: how far what it wears is on, 0..1 (a little more as it lands) */
    fun body(c: Canvas, p: LumiSpiralChoreo.Pose, calm: Boolean, softness: Float = 1f, worn: Float = 1f) =
        stage.drawBodyPose(c, p, calm, softness, worn)

    /** Origin between the eyes. The frames move with the whole face. */
    fun face(
        c: Canvas, p: LumiSpiralChoreo.Pose, settled: Float = 0f, concern: Float = 0f,
        curious: Boolean = false, eyeDx: Float = 0f, eyeDy: Float = 0f,
        mood: LumiMoodFace? = null, play: LumiPlayFace? = null, worn: Float = 1f,
    ) = fromBelly(c) {
        stage.drawFacePose(
            c, p.cheeks, p.lids, p.joy, p.wonder, p.gazeX, mood, settled, concern, curious, play = play, eyeDx = eyeDx, eyeDy = eyeDy,
        )
        if (glasses && worn > 0f) stage.drawGlasses(c, worn)
    }

    fun cheerGlasses(c: Canvas) {
        if (glasses) fromBelly(c) { stage.drawGlasses(c) }
    }

    fun star(c: Canvas) = stage.drawStarShape(c)

    private inline fun fromBelly(c: Canvas, draw: () -> Unit) {
        val save = c.save()
        c.translate(0f, -stage.eyeY)
        draw()
        c.restoreToCount(save)
    }
}
