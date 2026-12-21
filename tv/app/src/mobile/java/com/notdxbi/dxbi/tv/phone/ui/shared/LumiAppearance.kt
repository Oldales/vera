package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.runtime.Immutable
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.toArgb
import kotlin.math.pow

/** Five original fields stay first. A single legacy item still writes its original five-field save. */
@Immutable
data class LumiAppearance(
    val bodyId: String = LumiCatalog.DEFAULT_BODY,
    val flameId: String = LumiCatalog.DEFAULT_FLAME,
    val eyeId: String = LumiCatalog.DEFAULT_EYE,
    val smileId: String = LumiCatalog.DEFAULT_SMILE,
    val accessoryId: String = LumiCatalog.DEFAULT_ACCESSORY,
    val sizeId: String = LumiBodySize.DEFAULT.id,
    val earsId: String = "none",
    val eyewearId: String = "none",
) {
    val body: LumiBodyPreset get() = LumiCatalog.bodyOf(bodyId)
    val flame: LumiFlamePreset get() = LumiCatalog.flameOf(flameId)
    val eye: LumiEyePreset get() = LumiCatalog.eyeOf(eyeId)
    val smile: LumiSmilePreset get() = LumiCatalog.smileOf(smileId)
    val accessory: LumiAccessoryPreset get() = LumiCatalog.accessoryOf(accessoryId)
    val bodySize get() = LumiBodySize.of(sizeId)
    val hasGlasses get() = eyewearId != "none"
    // A rising gaze otherwise pushes the rims through the band or the Sailor pin.
    val lowBrim: Boolean get() = hasGlasses && when (accessoryId) {
        "beret", "nightcap", "sailor", "acorn", "bow", "matinee", "marigold" -> true
        else -> false
    }

    fun faceOffsetY(dy: Float, unit: Float = 1f): Float =
        if (lowBrim) (5f * unit + .35f * dy).coerceIn(3f * unit, 7f * unit) else dy

    val artworkWidth: Float get() = when {
        accessoryId == "halo" || earsId == "airmail" || earsId == "luna" || earsId == "axolotl" -> 216f
        accessory.coversWick || earsId == "pip" || accessoryId == "nightcap" -> 200f
        else -> 180f
    }

    // The last selected piece wins. Only clear a slot if its artwork occupies the same space.
    fun withHeadwear(id: String) = copy(accessoryId = id, earsId = if (fits(id, earsId)) earsId else "none")
    fun withEars(id: String) = copy(earsId = id, accessoryId = if (fits(accessoryId, id)) accessoryId else "none")

    val isDefault get() = this == Default

    fun summaryLabel(): String = if (isDefault) {
        "Default"
    } else {
        buildList {
            if (bodyId != LumiCatalog.DEFAULT_BODY) add(body.label)
            if (flameId != LumiCatalog.DEFAULT_FLAME) add(flame.label)
            if (eyeId != LumiCatalog.DEFAULT_EYE) add(eye.label)
            if (smileId != LumiCatalog.DEFAULT_SMILE) add(smile.label)
            if (sizeId != LumiBodySize.DEFAULT.id) add(bodySize.label)
            if (accessoryId != "none") add(accessory.label)
            if (earsId != "none") add(LumiCatalog.earsOf(earsId).label)
            if (hasGlasses) add(LumiCatalog.eyewearOf(eyewearId).label)
        }.take(3).joinToString(" · ")
    }

    fun serialize(): String {
        val base = "$bodyId|$flameId|$eyeId|$smileId|"
        if (sizeId == LumiBodySize.DEFAULT.id) {
            if (earsId == "none" && !hasGlasses) return base + accessoryId
            if (accessoryId == "none") {
                if (earsId == "cat_ears" && !hasGlasses) return base + earsId
                if (earsId == "none" && eyewearId == "glasses") return base + eyewearId
            }
        }
        return "$base$accessoryId|$sizeId|$earsId|$eyewearId"
    }

    companion object {
        val Default = LumiAppearance()

        // See LumiWardrobeSpec. The high ear and horn silhouettes need a free crown.
        fun fits(head: String, sides: String): Boolean = when (head) {
            "none" -> true
            "halo" -> sides != "lop"
            "sprout", "seedling", "beret" -> sides == "none" || sides == "airmail" || sides == "axolotl"
            "bow", "matinee", "marigold" -> sides == "none" || sides == "airmail"
            else -> sides == "none"
        }

        fun parse(raw: String?): LumiAppearance {
            if (raw.isNullOrBlank()) return Default
            val parts = raw.split('|')
            val old = parts.getOrNull(4)
            val hat = LumiCatalog.accessoryOf(old).id
            val sides = LumiCatalog.earsOf(parts.getOrNull(6) ?: old).id
            return LumiAppearance(
                bodyId = LumiCatalog.bodyOf(parts.getOrNull(0)).id,
                flameId = LumiCatalog.flameOf(parts.getOrNull(1)).id,
                eyeId = LumiCatalog.eyeOf(parts.getOrNull(2)).id,
                smileId = LumiCatalog.smileOf(parts.getOrNull(3)).id,
                accessoryId = hat,
                sizeId = LumiBodySize.of(parts.getOrNull(5)).id,
                earsId = if (fits(hat, sides)) sides else "none",
                eyewearId = LumiCatalog.eyewearOf(parts.getOrNull(7) ?: old).id,
            )
        }
    }
}

@Immutable
data class LumiBodyPreset(
    val id: String,
    val label: String,
    val crown: Color,
    val mid: Color,
    val shadow: Color,
    val outline: Color,
    val blush: Color,
    val eyeInk: Color,
    val mouthInk: Color,
    val swatch: Color,
    val darkBody: Boolean = false,
)

@Immutable
data class LumiFlamePreset(
    val id: String,
    val label: String,
    val outer: Color,
    val inner: Color,
    val core: Color,
    val rim: Color,
    val pale: Color,
    val soft: Color,
    val deepGlow: Color,
    val peachWash: Color,
    val swatch: Color,
)

@Immutable
data class LumiEyePreset(
    val id: String,
    val label: String,
)

@Immutable
data class LumiSmilePreset(
    val id: String,
    val label: String,
)

@Immutable
data class LumiAccessoryPreset(
    val id: String,
    val label: String,
    /** Sheet 10. A fitted crown covers the wick and raises the star by this many artwork units. */
    val fittedCrownLift: Float = 0f,
    val crownStiffness: Float = 0f,
    val crownPivot: Float = 0f,
    val crownHeight: Float = 0f,
) {
    val coversWick: Boolean get() = fittedCrownLift > 0f
    val wickInFront: Boolean get() = id == "beret" || id == "nightcap"

    // Sheet 10 keeps the band on the head while the crown resists compression.
    fun counterScale(scale: Float) = scale.pow(-crownStiffness)
    fun liftAt(sy: Float) = if (coversWick) fittedCrownLift + crownHeight * (counterScale(sy) - 1f) else 0f
}

object LumiCatalog {
    const val DEFAULT_BODY = "porcelain"
    const val DEFAULT_FLAME = "amber"
    const val DEFAULT_EYE = "dots"
    const val DEFAULT_SMILE = "simple"
    const val DEFAULT_ACCESSORY = "none"

    val BODIES = listOf(
        LumiBodyPreset(
            id = "porcelain",
            label = "Porcelain",
            crown = VeraTokens.LumiBodyCrown,
            mid = VeraTokens.LumiBodyMid,
            shadow = VeraTokens.LumiBodyShadow,
            outline = VeraTokens.LumiOutline,
            blush = VeraTokens.LumiBlush,
            eyeInk = VeraTokens.LumiEye,
            mouthInk = VeraTokens.LumiMouth,
            swatch = VeraTokens.Ivory,
        ),
        LumiBodyPreset(
            id = "blossom",
            label = "Blossom",
            crown = Color(0xFFFCECEF),
            mid = Color(0xFFE3C2CB),
            shadow = Color(0xFFB55268),
            outline = Color(0xB82D1C22),
            blush = Color(0xFFE8788E),
            eyeInk = Color(0xFF1A1216),
            mouthInk = Color(0xFF24161B),
            swatch = Color(0xFFFFBAC1),
        ),
        LumiBodyPreset(
            id = "matcha",
            label = "Matcha",
            crown = Color(0xFFEBF2E4),
            mid = Color(0xFFBDCEB2),
            shadow = Color(0xFF56774A),
            outline = Color(0xB81E261C),
            blush = Color(0xFFE68F7E),
            eyeInk = Color(0xFF131914),
            mouthInk = Color(0xFF1B221C),
            swatch = Color(0xFFC5E59A),
        ),
        LumiBodyPreset(
            id = "cloud",
            label = "Cloud",
            crown = Color(0xFFEAF2FA),
            mid = Color(0xFFBACCE0),
            shadow = Color(0xFF446599),
            outline = Color(0xB81B222C),
            blush = Color(0xFFE58692),
            eyeInk = Color(0xFF11151C),
            mouthInk = Color(0xFF181D26),
            swatch = Color(0xFFAEDDF5),
        ),
        LumiBodyPreset(
            id = "taro",
            label = "Taro",
            crown = Color(0xFFF1ECFA),
            mid = Color(0xFFC7BBE0),
            shadow = Color(0xFF674784),
            outline = Color(0xB8221D2D),
            blush = Color(0xFFE8869C),
            eyeInk = Color(0xFF16131E),
            mouthInk = Color(0xFF1E1928),
            swatch = Color(0xFFD4BCFA),
        ),
        LumiBodyPreset(
            id = "charcoal",
            label = "Charcoal",
            crown = Color(0xFF5A5A6A),
            mid = Color(0xFF3B3B48),
            shadow = Color(0xFF100E23),
            outline = Color(0xD88E8EA4),
            blush = Color(0xFFE8917D),
            eyeInk = Color(0xFFF5F1E8),
            mouthInk = Color(0xFFF2ECE2),
            swatch = Color(0xFF444258),
            darkBody = true,
        ),
    )

    val FLAMES = listOf(
        LumiFlamePreset(
            id = "amber",
            label = "Tungsten",
            outer = Color(0xFFF5911E),
            inner = Color(0xFFFFD63B),
            core = Color(0xFFFFE958),
            rim = Color(0xFFFFCB24),
            pale = Color(0xFFFFDF8A),
            soft = Color(0xFFE5B567),
            deepGlow = Color(0xFF8A3D1F),
            peachWash = Color(0xFFFEC486),
            swatch = VeraTokens.BrandAmber,
        ),
        LumiFlamePreset(
            id = "sakura",
            label = "Rose",
            outer = Color(0xFFFF6982),
            inner = Color(0xFFFFA8BF),
            core = Color(0xFFFFD2DF),
            rim = Color(0xFFFF7D9E),
            pale = Color(0xFFFFC2D2),
            soft = Color(0xFFE595AB),
            deepGlow = Color(0xFF7D2440),
            peachWash = Color(0xFFFFB2C8),
            swatch = Color(0xFFFF6982),
        ),
        LumiFlamePreset(
            id = "glacier",
            label = "Glacier",
            outer = Color(0xFF4EC5EF),
            inner = Color(0xFF8BE5FF),
            core = Color(0xFFD0F6FF),
            rim = Color(0xFF56CCFF),
            pale = Color(0xFFB3EEFF),
            soft = Color(0xFF7CCCE6),
            deepGlow = Color(0xFF184C6E),
            peachWash = Color(0xFF9EE4FA),
            swatch = Color(0xFF4EC5EF),
        ),
        LumiFlamePreset(
            id = "aurora",
            label = "Aurora",
            outer = Color(0xFF4ADBA2),
            inner = Color(0xFF90F2BE),
            core = Color(0xFFD6FFE8),
            rim = Color(0xFF5AE09F),
            pale = Color(0xFFB8F7D6),
            soft = Color(0xFF7FD4AA),
            deepGlow = Color(0xFF18583B),
            peachWash = Color(0xFFA6F2CA),
            swatch = Color(0xFF4ADBA2),
        ),
        LumiFlamePreset(
            id = "amethyst",
            label = "Amethyst",
            outer = Color(0xFFB589FF),
            inner = Color(0xFFD0B2FF),
            core = Color(0xFFECE0FF),
            rim = Color(0xFFB388FF),
            pale = Color(0xFFDFCCFF),
            soft = Color(0xFFB699E8),
            deepGlow = Color(0xFF472578),
            peachWash = Color(0xFFD2BAFA),
            swatch = Color(0xFFB589FF),
        ),
    )

    val EYES = listOf(
        LumiEyePreset(DEFAULT_EYE, "Dots"),
        LumiEyePreset("starry", "Starry"),
        LumiEyePreset("button", "Button"),
        LumiEyePreset("sparkle", "Sparkle"),
        LumiEyePreset("cozy", "Cozy"),
    )

    val SMILES = listOf(
        LumiSmilePreset(DEFAULT_SMILE, "Simple"),
        LumiSmilePreset("adventure", "Adventure"),
        LumiSmilePreset("cat", "Cat :3"),
        LumiSmilePreset("bean", "Soft bean"),
        LumiSmilePreset("tiny", "Tiny"),
    )

    val ACCESSORIES = listOf(
        LumiAccessoryPreset("none", "None"),
        LumiAccessoryPreset("sprout", "Sprout"),
        LumiAccessoryPreset("beret", "Director"), // Preserve the original saved beret ID.
        LumiAccessoryPreset("nightcap", "Nightcap"),
        LumiAccessoryPreset(
            "sailor", "Sailor", fittedCrownLift = 4f,
            crownStiffness = 0.6f, crownPivot = -58f, crownHeight = 18f,
        ),
        LumiAccessoryPreset(
            "acorn", "Acorn", fittedCrownLift = 9f,
            crownStiffness = 0.81f, crownPivot = -62f, crownHeight = 22f,
        ),
        LumiAccessoryPreset("halo", "Halo"),
        LumiAccessoryPreset("bow", "Ribbon"),
        LumiAccessoryPreset("seedling", "Seedling"),
        LumiAccessoryPreset("matinee", "Matinée"),
        LumiAccessoryPreset("marigold", "Marigold"),
    )

    val EARS = listOf(
        LumiAccessoryPreset("none", "None"),
        LumiAccessoryPreset("cat_ears", "Cat ears"),
        LumiAccessoryPreset("catnap", "Catnap"),
        LumiAccessoryPreset("lop", "Lop"),
        LumiAccessoryPreset("biscuit", "Biscuit"),
        LumiAccessoryPreset("pip", "Pip"),
        LumiAccessoryPreset("hifi", "Hi-fi"),
        LumiAccessoryPreset("axolotl", "Axolotl"),
        LumiAccessoryPreset("airmail", "Airmail"),
        LumiAccessoryPreset("luna", "Luna"),
    )

    val EYEWEAR = listOf(
        LumiAccessoryPreset("none", "None"),
        LumiAccessoryPreset("glasses", "Glasses"),
        LumiAccessoryPreset("bookworm", "Bookworm"),
    )

    fun bodyOf(id: String?): LumiBodyPreset = BODIES.firstOrNull { it.id == id } ?: BODIES[0]
    fun flameOf(id: String?): LumiFlamePreset = FLAMES.firstOrNull { it.id == id } ?: FLAMES[0]
    fun eyeOf(id: String?): LumiEyePreset = EYES.firstOrNull { it.id == id } ?: EYES[0]
    fun smileOf(id: String?): LumiSmilePreset = SMILES.firstOrNull { it.id == id } ?: SMILES[0]
    fun earsOf(id: String?) = EARS.firstOrNull { it.id == id } ?: EARS[0]
    fun eyewearOf(id: String?) = EYEWEAR.firstOrNull { it.id == id } ?: EYEWEAR[0]
    fun accessoryOf(id: String?): LumiAccessoryPreset = ACCESSORIES.firstOrNull { it.id == id } ?: ACCESSORIES[0]
}

/** All three Lumi loading scenes keep their own stage effects but share the launch art and face anchors.
 * Constructed in drawWithCache, once per size and set of appearance choices.
 */
internal class LumiStageArt(
    appearance: LumiAppearance,
    width: Float,
    private val cx: Float,
    height: Float,
    density: Float,
    /** Where the body's bottom sits; the classic stages stand Lumi on the bottom edge. */
    baseLine: Float = height - width / 136f,
    closeUp: Boolean = false,
    body: LumiBodyPreset = appearance.body,
    glint: Color? = null,
) {
    private val bodySize = appearance.bodySize
    private val headwear = appearance.accessory
    private val tiltedHat = headwear.wickInFront
    private val costume = LumiCostume(appearance, body)
    val unit = width / 136f
    private val amber = appearance.flameId == LumiCatalog.DEFAULT_FLAME
    val halo = appearance.accessoryId == "halo"
    private val art = LumiArtwork(
        bodySize = bodySize,
        showWick = !headwear.coversWick,
        closeUp = closeUp,
        ivory = body.swatch.toArgb(),
        widthDp = width / density,
        shadow = if (appearance.bodyId == LumiCatalog.DEFAULT_BODY) 0x7B654F else body.shadow.toArgb(),
        starCore = if (amber || glint != null) null else appearance.flame.core.toArgb(),
        amber = (glint ?: if (amber) VeraTokens.BrandAmber else appearance.flame.outer).toArgb(),
        ink = body.eyeInk.toArgb(),
        outline = if (body.darkBody) body.outline.toArgb() else null,
    )
    val dotEyes = appearance.eyeId == LumiCatalog.DEFAULT_EYE
    val simpleSmile = appearance.smileId == LumiCatalog.DEFAULT_SMILE
    val baseY = baseLine
    val bodyHeight = 81f * unit
    val crownY = baseY - 66f * unit
    val eyeY = baseY - 33f * unit
    val eyeOffset = 25f * unit
    val eyeRadius = if (dotEyes || appearance.lowBrim) 8.35f * unit else 25f * width / 320f
    val mouthY = eyeY + 6.4f * unit

    fun drawBody(
        canvas: android.graphics.Canvas, starPop: Float, clock: Float, calm: Boolean,
        sx: Float = 1f, sy: Float = 1f, motion: Float = 0f,
    ) {
        val save = canvas.save()
        canvas.translate(cx, baseY)
        canvas.scale(unit, unit)
        // A custom halo takes the star's place above the tuft.
        val scale = if (halo) 0f else starPop
        val swing = if (calm) 0f else motion
        val warmth = if (amber) scale else 0f
        costume.behind(canvas, swing)
        if (bodySize == LumiBodySize.DEFAULT) art.drawBody(canvas, tipAlpha = warmth, tiltedHat = tiltedHat)
        else art.drawSoftBody(canvas, 13f, -81f, 1f, warmth, tiltedHat)
        costume.front(canvas, clock, calm, swing, sx, sy)
        if (tiltedHat) art.drawFrontWick(canvas, 13f, -81f, warmth)
        if (scale > 0f) {
            canvas.translate(LumiSpiralChoreo.REST_X, LumiSpiralChoreo.REST_Y - headwear.liftAt(sy))
            canvas.rotate(-6f)
            canvas.scale(0.86f * scale, 0.86f * scale)
            art.drawStar(canvas)
        }
        canvas.restoreToCount(save)
    }

    fun drawFace(canvas: android.graphics.Canvas, blink: Float, happy: Boolean, wonder: Float = 0f, showEyes: Boolean = true) {
        if (!dotEyes && !simpleSmile) return
        val save = canvas.save()
        canvas.translate(cx, eyeY)
        canvas.scale(unit, unit)
        art.drawFace(
            canvas, lids = if (happy) 1f else blink, joy = if (happy) 1f else 0f,
            wonder = wonder, drawEyes = showEyes && dotEyes, drawMouth = simpleSmile,
        )
        canvas.restoreToCount(save)
    }

    fun drawFlareBody(
        canvas: android.graphics.Canvas, pose: LumiFlarePose, clock: Float, calm: Boolean, faceOffset: Float,
        sx: Float, sy: Float,
    ) {
        val tipAlpha = if (amber && !halo) pose.tip else 0f
        val motion = if (calm) 0f else pose.flop
        // The model sheet places freckles relative to the face, below the rising cheeks.
        val markOffset = faceOffset - 5f * pose.cheeks - 1.7f * bodySize.cheeks
        onFace(canvas) {
            costume.behind(canvas, motion)
            art.drawSoftBody(canvas, pose.wickX, pose.wickY, pose.puff, tipAlpha, tiltedHat)
            costume.front(canvas, clock, calm, motion, sx, sy, markOffset)
            if (tiltedHat) art.drawFrontWick(canvas, pose.wickX, pose.wickY, tipAlpha)
        }
    }

    fun drawFlareFace(canvas: android.graphics.Canvas, pose: LumiFlarePose) {
        if (!dotEyes && !simpleSmile) return
        val save = canvas.save()
        canvas.translate(cx, eyeY)
        canvas.scale(unit, unit)
        art.drawFlareFace(canvas, pose, drawEyes = dotEyes, drawMouth = simpleSmile)
        canvas.restoreToCount(save)
    }

    /** Spiral shares the model sheet contour with Flare. The star has its own transform. */
    fun drawBodyPose(canvas: android.graphics.Canvas, pose: LumiSpiralChoreo.Pose, clock: Float, calm: Boolean, softness: Float = 1f) {
        val swing = if (calm) 0f else pose.hatMotion
        val warmth = if (amber && !halo) pose.tipAlpha else 0f
        val x = 13f + pose.bend
        val y = -81f + pose.wickDy
        onFace(canvas) {
            val hop = if (calm) null else pose
            costume.behind(canvas, swing, hop)
            art.drawSoftBody(canvas, x, y, pose.puff, warmth, tiltedHat, pose.round, pose.drop, pose.flick, softness)
            costume.front(canvas, clock, calm, swing, pose.sx, pose.sy, pose.faceY - 5f * pose.cheeks - 1.7f * bodySize.cheeks, hop)
            if (tiltedHat) art.drawFrontWick(canvas, x, y, warmth, pose.flick)
        }
    }

    /** Lumi spiral: the face moved by ([dx], [dy]) artwork units, with partial lids and joy and the v10 gaze squash. */
    fun drawFacePose(
        canvas: android.graphics.Canvas, cheeks: Float, lids: Float, joy: Float, wonder: Float,
        gazeX: Float, frown: Boolean,
        settled: Float = 0f, concern: Float = 0f, curious: Boolean = false,
        drawEyes: Boolean = dotEyes, drawMouth: Boolean = simpleSmile,
    ) {
        if (!drawEyes && !drawMouth) return
        val save = canvas.save()
        canvas.translate(cx, eyeY)
        canvas.scale(unit, unit)
        art.drawSoftFace(canvas, lids, joy, wonder, cheeks, gazeX, frown, drawEyes, drawMouth, settled, concern, curious)
        canvas.restoreToCount(save)
    }

    private inline fun onFace(canvas: android.graphics.Canvas, draw: () -> Unit) {
        val save = canvas.save()
        canvas.translate(cx, baseY)
        canvas.scale(unit, unit)
        draw()
        canvas.restoreToCount(save)
    }

    fun drawGlasses(canvas: android.graphics.Canvas) = onFace(canvas) { costume.glasses(canvas) }
    fun drawSmile(canvas: android.graphics.Canvas, happy: Boolean) = onFace(canvas) { costume.smile(canvas, happy) }

    /** The star alone, centred on the canvas origin in artwork units (callers place, spin and scale it). */
    fun drawStarShape(canvas: android.graphics.Canvas) = art.drawStar(canvas)
    fun drawStarShape(canvas: android.graphics.Canvas, color: Int, alpha: Float) = art.drawStar(canvas, color, alpha)
}

/**
 * Custom eye presets and mood-specific eyelid masks. The normal dot eyes use [LumiArtwork].
 */
internal fun DrawScope.drawLumiModularEye(
    eyeId: String,
    body: LumiBodyPreset,
    center: Offset,
    radius: Float,
    eyeClip: Path,
    moodClip: Path?,
    lookX: Float,
    lookY: Float,
    lidProgress: Float,
    glisten: Boolean,
    beamAlpha: Float,
    u: Float,
    lidStrokeW: Float,
    scratch: Path,
    overheadRim: Boolean = true,
) {
    val irisInk = if (body.darkBody) Color(0xFF0A0A0F) else body.eyeInk
    val lineInk = body.eyeInk
    val catchlight = VeraTokens.LumiCatchlight

    fun DrawScope.renderInterior() {
        when (eyeId) {
            LumiCatalog.DEFAULT_EYE -> {
                // The sad and irritated poses clip the dot against the angled lid.
                drawCircle(lineInk, radius, center)
                return
            }
            "button" -> {
                // Two little vertical ink dashes, with enough room to follow a finger.
                val dx = center.x + lookX * 0.6f
                val dy = center.y + lookY * 0.5f
                drawOval(lineInk, Offset(dx - radius * 0.42f, dy - radius * 0.68f), Size(radius * 0.84f, radius * 1.36f))
            }
            "sparkle" -> {
                drawCircle(irisInk, radius, center)
                drawStageStar(scratch, center + Offset(lookX, lookY) * 0.46f, radius * 0.78f, catchlight, -9f)
                drawCircle(catchlight, radius * 0.12f, center + Offset(radius, radius) * 0.5f)
            }
            "cozy" -> {
                // Sleepy half moons. A shaped lower half avoids painting a patch over the dome.
                val y = center.y - radius * 0.16f
                scratch.rewind()
                scratch.moveTo(center.x - radius * 0.8f, y)
                scratch.cubicTo(center.x - radius * 0.7f, y + radius * 1.23f,
                    center.x + radius * 0.7f, y + radius * 1.23f, center.x + radius * 0.8f, y)
                scratch.close()
                drawPath(scratch, lineInk)
                drawLine(lineInk, Offset(center.x - radius, y), Offset(center.x + radius, y),
                    strokeWidth = lidStrokeW, cap = StrokeCap.Round)
            }
            else -> {
                drawCircle(irisInk, radius, center)
                val glint = center + Offset(lookX, lookY) * 0.48f
                drawCircle(catchlight, radius * 0.39f, glint - Offset(radius * 0.26f, radius * 0.29f))
                drawCircle(catchlight, radius * 0.16f, glint + Offset(radius * 0.42f, radius * 0.13f))
                drawOval(body.blush, center + Offset(-radius * 0.35f, radius * 0.45f), Size(radius * 0.7f, radius * 0.27f))
            }
        }

        if (glisten) {
            drawCircle(
                VeraTokens.LumiGloomBlue.copy(alpha = 0.55f),
                radius * 0.22f,
                Offset(center.x - radius * 0.10f, center.y + radius * 0.44f),
            )
        }
        // Warm overhead rim reflection on Starry/Sparkle eyes (flare stage only; subtle cool rim on Charcoal)
        if (overheadRim && !body.darkBody && (eyeId == "starry" || eyeId == "sparkle") && lidProgress < 0.35f && moodClip == null) {
            val rimA = (0.24f * (1f - lidProgress / 0.35f) * (0.45f + 0.55f * beamAlpha)).coerceIn(0f, 0.30f)
            drawOval(
                color = Color(0xFFFFE49E).copy(alpha = rimA),
                topLeft = Offset(center.x - 16f * u + lookX * 0.25f, center.y - radius - 3f * u),
                size = Size(32f * u, 13f * u),
            )
        }
        if (lidProgress > 0.01f) {
            val lidBottom = (center.y - radius - 2f * u) + (radius * 2.02f) * lidProgress
            drawRect(
                color = body.swatch,
                topLeft = Offset(center.x - radius - 2f * u, center.y - radius - 4f * u),
                size = Size(radius * 2f + 4f * u, (lidBottom - (center.y - radius - 4f * u)).coerceAtLeast(0f)),
            )
            drawLine(
                color = lineInk,
                start = Offset(center.x - radius * 0.92f, lidBottom),
                end = Offset(center.x + radius * 0.92f, lidBottom),
                strokeWidth = lidStrokeW * 0.85f,
                cap = StrokeCap.Round,
            )
        }
    }

    if (body.darkBody && (eyeId == "starry" || eyeId == "sparkle")) {
        drawCircle(body.eyeInk, radius + 1.4f * u, center)
    }
    clipPath(eyeClip) {
        if (moodClip != null) {
            clipPath(moodClip) { renderInterior() }
        } else {
            renderInterior()
        }
    }
}
