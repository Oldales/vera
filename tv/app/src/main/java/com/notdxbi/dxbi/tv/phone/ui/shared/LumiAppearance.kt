package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.toArgb
import kotlin.math.pow

/** Five original fields stay first. A look with only headwear at the default size still writes just those five. */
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
        "beret", "nightcap", "sailor", "acorn", "matinee", "marigold" -> true
        else -> false
    }

    fun faceOffsetY(dy: Float, unit: Float = 1f): Float =
        if (lowBrim) (5f * unit + .35f * dy).coerceIn(3f * unit, 7f * unit) else dy

    val artworkWidth: Float get() = when {
        earsId == "airmail" || earsId == "luna" || earsId == "axolotl" -> 216f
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
        if (sizeId == LumiBodySize.DEFAULT.id && earsId == "none" && !hasGlasses) return base + accessoryId
        return "$base$accessoryId|$sizeId|$earsId|$eyewearId"
    }

    companion object {
        val Default = LumiAppearance()

        // See LumiWardrobeSpec. The high ear and horn silhouettes need a free crown.
        fun fits(head: String, sides: String): Boolean = when (head) {
            "none" -> true
            "seedling", "beret" -> sides == "none" || sides == "airmail" || sides == "axolotl"
            "matinee", "marigold" -> sides == "none" || sides == "airmail"
            else -> sides == "none"
        }

        fun parse(raw: String?): LumiAppearance {
            if (raw.isNullOrBlank()) return Default
            val parts = raw.split('|').map(LumiCatalog::currentId)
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
    val swatch: Color,
    val shadow: Color,
    val eyeInk: Color = VeraTokens.LumiEye,
    /** A thin edge that keeps a dark body readable on the dark app. */
    val rim: Color? = null,
    val glasses: Color = Color(0xFF523F36),
)

/** The star is always the flat [swatch]. The other tones light the stage around it. */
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
) {
    /** A star from the character guide. Its stage light comes from the one colour. */
    constructor(id: String, label: String, star: Color) : this(
        id, label,
        outer = star,
        inner = lerp(star, Color.White, 0.4f),
        core = lerp(star, Color.White, 0.7f),
        rim = star,
        pale = lerp(star, Color.White, 0.55f),
        soft = lerp(star, Color.White, 0.2f),
        deepGlow = lerp(star, Color.Black, 0.6f),
        peachWash = lerp(star, Color.White, 0.5f),
        swatch = star,
    )
}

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

    // Colours, stars and shading follow the character guide (vera/design/lumi-model/index.html).
    val BODIES = listOf(
        LumiBodyPreset(DEFAULT_BODY, "Porcelain", VeraTokens.Ivory, Color(0xFF7B654F)),
        LumiBodyPreset("pink", "Pink", Color(0xFFF8CDD0), Color(0xFFB45065)),
        LumiBodyPreset("peach", "Peach", Color(0xFFF6D6C5), Color(0xFF985139)),
        LumiBodyPreset("honey", "Honey", Color(0xFFF5D7AE), Color(0xFF835031)),
        LumiBodyPreset("sage", "Sage", Color(0xFFD4E3C6), Color(0xFF526840)),
        LumiBodyPreset("mint", "Mint", Color(0xFFBCE0CE), Color(0xFF4D927C)),
        LumiBodyPreset("sky", "Sky", Color(0xFFC4E0EE), Color(0xFF437698)),
        LumiBodyPreset("periwinkle", "Periwinkle", Color(0xFFD3DBF1), Color(0xFF516283)),
        // Vera's own dark body, not in the guide.
        LumiBodyPreset(
            "charcoal", "Charcoal", Color(0xFF444258), Color(0xFF100E23),
            eyeInk = Color(0xFFF5F1E8), rim = Color(0xD88E8EA4), glasses = Color(0xFFFFCF73),
        ),
    )

    val FLAMES = listOf(
        LumiFlamePreset(
            id = DEFAULT_FLAME,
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
        LumiFlamePreset("coral", "Coral", Color(0xFFE99476)),
        LumiFlamePreset("rose", "Rose", Color(0xFFEB8786)),
        LumiFlamePreset("tangerine", "Tangerine", Color(0xFFE99B53)),
        LumiFlamePreset("lemon", "Lemon", Color(0xFFECC867)),
        LumiFlamePreset("blue", "Blue", Color(0xFF83C3DC)),
    )

    val EYES = listOf(
        LumiEyePreset(DEFAULT_EYE, "Dots"),
        LumiEyePreset("cozy", "Cozy"),
        LumiEyePreset("smug", "Smug"),
    )

    val SMILES = listOf(
        LumiSmilePreset(DEFAULT_SMILE, "Simple"),
        LumiSmilePreset("cat", "Cat :3"),
        LumiSmilePreset("bean", "Soft bean"),
        LumiSmilePreset("tiny", "Tiny"),
    )

    val ACCESSORIES = listOf(
        LumiAccessoryPreset("none", "None"),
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
        LumiAccessoryPreset("seedling", "Seedling"),
        LumiAccessoryPreset("matinee", "Matinée"),
        LumiAccessoryPreset("marigold", "Marigold"),
    )

    val EARS = listOf(
        LumiAccessoryPreset("none", "None"),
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
        LumiAccessoryPreset("bookworm", "Bookworm"),
    )

    /**
     * Saved looks may still name an option that has been retired. Each opens as the nearest one in the same slot
     * (LumiWardrobeSpec). Halo has no successor and falls back to none.
     */
    fun currentId(id: String): String = when (id) {
        "sprout" -> "seedling"
        "bow" -> "matinee"
        "cat_ears" -> "catnap"
        "glasses" -> "bookworm"
        "blossom" -> "pink"
        "matcha" -> "sage"
        "cloud" -> "sky"
        "taro" -> "periwinkle"
        "sakura" -> "rose"
        "glacier" -> "blue"
        "aurora", "amethyst" -> DEFAULT_FLAME
        "starry", "button", "sparkle" -> DEFAULT_EYE
        "adventure" -> DEFAULT_SMILE
        else -> id
    }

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
    private val art = LumiArtwork(
        bodySize = bodySize,
        showWick = !headwear.coversWick,
        closeUp = closeUp,
        ivory = body.swatch.toArgb(),
        widthDp = width / density,
        shadow = body.shadow.toArgb(),
        amber = (glint ?: appearance.flame.swatch).toArgb(),
        ink = body.eyeInk.toArgb(),
        rim = body.rim?.toArgb(),
        eyes = appearance.eyeId,
        smile = appearance.smileId,
        glasses = appearance.hasGlasses,
    )
    val baseY = baseLine
    val bodyHeight = 81f * unit
    val crownY = baseY - 66f * unit
    val eyeY = baseY - 33f * unit

    fun drawBody(
        canvas: android.graphics.Canvas, starPop: Float, calm: Boolean,
        sx: Float = 1f, sy: Float = 1f, motion: Float = 0f,
    ) {
        val save = canvas.save()
        canvas.translate(cx, baseY)
        canvas.scale(unit, unit)
        val swing = if (calm) 0f else motion
        costume.behind(canvas, swing)
        if (bodySize == LumiBodySize.DEFAULT) art.drawBody(canvas, tipAlpha = starPop, tiltedHat = tiltedHat)
        else art.drawSoftBody(canvas, 13f, -81f, 1f, starPop, tiltedHat)
        costume.front(canvas, swing, sx, sy)
        if (tiltedHat) art.drawFrontWick(canvas, 13f, -81f, starPop)
        if (starPop > 0f) {
            canvas.translate(LumiSpiralChoreo.REST_X, LumiSpiralChoreo.REST_Y - headwear.liftAt(sy))
            canvas.rotate(-6f)
            canvas.scale(0.86f * starPop, 0.86f * starPop)
            art.drawStar(canvas)
        }
        canvas.restoreToCount(save)
    }

    /** The look's own face at rest. */
    fun drawFace(canvas: android.graphics.Canvas, showEyes: Boolean = true) =
        drawFacePose(canvas, cheeks = 0f, lids = 0f, joy = 0f, wonder = 0f, gazeX = 0f, showEyes = showEyes)

    fun drawFlareBody(
        canvas: android.graphics.Canvas, pose: LumiFlarePose, calm: Boolean, faceOffset: Float,
        sx: Float, sy: Float, scene: LumiBodyLight? = null,
    ) {
        val motion = if (calm) 0f else pose.flop
        costume.scene = scene
        // The model sheet places freckles relative to the face, below the rising cheeks.
        val markOffset = faceOffset - 5f * pose.cheeks - 1.7f * bodySize.cheeks
        onFace(canvas) {
            costume.behind(canvas, motion)
            art.drawSoftBody(canvas, pose.wickX, pose.wickY, pose.puff, pose.tip, tiltedHat, scene = scene)
            costume.front(canvas, motion, sx, sy, markOffset)
            if (tiltedHat) art.drawFrontWick(canvas, pose.wickX, pose.wickY, pose.tip, scene = scene)
        }
    }

    private val playFace = LumiPlayFace()

    /**
     * The face on the three loading screens: the entrance's own, then whatever the mood, the hand, the star, the nap and
     * the goodbye ([bye]) make of it. [physics] is null in Calm. [blink] is how much of a blink the stage lets through.
     */
    fun drawStageFace(
        canvas: android.graphics.Canvas, physics: LumiStagePhysics?, cheeks: Float, lids: Float, joy: Float, wonder: Float,
        blink: Float, gazeX: Float = 0f, startled: Float = 0f, bye: Float = 0f, eyeDx: Float = 0f, eyeDy: Float = 0f,
    ) {
        if (physics == null) {
            drawFacePose(canvas, cheeks, maxOf(lids, joy), joy, wonder * (1f - joy), gazeX)
            return
        }
        val mood = physics.mood
        val pet = physics.petting
        val nap = physics.nap
        val star = physics.star
        val own = mood.rest
        val start = maxOf(startled, nap.startled)
        val cheer = maxOf(pet.cheer, star.cheer, bye)
        val settled = maxOf(pet.settled, nap.doze * (1f - start) * (1f - bye))
        val glad = maxOf(joy, cheer * (1f - pet.settled)) * own
        playFace.giggle = pet.giggle
        playFace.laugh = pet.laugh
        playFace.startled = start * (1f - bye)
        playFace.sleepy = nap.sleepy * (1f - start) * (1f - bye)
        playFace.yawn = nap.yawn * (1f - start) * (1f - bye)
        drawFacePose(
            canvas, maxOf(cheeks, 0.47f * pet.stroke, 0.24f * cheer),
            lids = maxOf(maxOf(lids, joy, cheer) * own, blink * (1f - star.gasp), settled), joy = glad,
            wonder = maxOf(wonder, star.gasp * own) * (1f - glad), gazeX = gazeX, mood = mood, settled = settled, play = playFace,
            eyeDx = eyeDx, eyeDy = eyeDy,
        )
    }

    /** Spiral shares the model sheet contour with Flare. The star has its own transform. */
    fun drawBodyPose(canvas: android.graphics.Canvas, pose: LumiSpiralChoreo.Pose, calm: Boolean, softness: Float = 1f, worn: Float = 1f) {
        val swing = if (calm) 0f else pose.hatMotion
        val x = 13f + pose.bend
        val y = -81f + pose.wickDy
        onFace(canvas) {
            val hop = if (calm) null else pose
            wearing(canvas, worn) { costume.behind(canvas, swing, hop) }
            art.drawSoftBody(canvas, x, y, pose.puff, pose.tipAlpha, tiltedHat, pose.round, pose.drop, pose.flick, softness)
            wearing(canvas, worn) { costume.front(canvas, swing, pose.sx, pose.sy, pose.faceY - 5f * pose.cheeks - 1.7f * bodySize.cheeks, hop) }
            if (tiltedHat) art.drawFrontWick(canvas, x, y, pose.tipAlpha, pose.flick)
        }
    }

    /** Every stage and mark draws the chosen eyes and mouth here, with partial lids and joy and the v10 gaze squash. */
    fun drawFacePose(
        canvas: android.graphics.Canvas, cheeks: Float, lids: Float, joy: Float, wonder: Float,
        gazeX: Float, mood: LumiMoodFace? = null,
        settled: Float = 0f, concern: Float = 0f, curious: Boolean = false,
        showEyes: Boolean = true, play: LumiPlayFace? = null, eyeDx: Float = 0f, eyeDy: Float = 0f,
    ) {
        val save = canvas.save()
        canvas.translate(cx, eyeY)
        canvas.scale(unit, unit)
        art.drawSoftFace(canvas, lids, joy, wonder, cheeks, gazeX, mood, settled, concern, curious, showEyes, play, eyeDx, eyeDy)
        canvas.restoreToCount(save)
    }

    private inline fun onFace(canvas: android.graphics.Canvas, draw: () -> Unit) {
        val save = canvas.save()
        canvas.translate(cx, baseY)
        canvas.scale(unit, unit)
        draw()
        canvas.restoreToCount(save)
    }

    fun drawGlasses(canvas: android.graphics.Canvas, worn: Float = 1f) = onFace(canvas) { wearing(canvas, worn) { costume.glasses(canvas) } }

    /** What Lumi puts on grows out of the middle of its head */
    private inline fun wearing(canvas: android.graphics.Canvas, worn: Float, draw: () -> Unit) {
        if (worn == 1f) return draw()
        if (worn <= 0f) return
        val save = canvas.save()
        canvas.scale(worn, worn, 0f, -58f)
        draw()
        canvas.restoreToCount(save)
    }

    /** The star alone, centred on the canvas origin in artwork units (callers place, spin and scale it). */
    fun drawStarShape(canvas: android.graphics.Canvas) = art.drawStar(canvas)
    fun drawStarShape(canvas: android.graphics.Canvas, color: Int, alpha: Float) = art.drawStar(canvas, color, alpha)
}
