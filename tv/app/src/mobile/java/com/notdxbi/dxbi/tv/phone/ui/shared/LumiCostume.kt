package com.notdxbi.dxbi.tv.phone.ui.shared

import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidPath
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.PathParser
import kotlin.math.sin

/**
 * Cut-paper shapes in the same 136-unit frame as LumiArtwork. Compile only the selected
 * costume in drawWithCache. The body owns the ears and crown, the moving face owns the specs.
 */
internal class LumiCostume(look: LumiAppearance) {
    private val ink = Color(0xFF30212A)
    private val cream = Color(0xFFFFF3D6)
    private val body = look.body
    private val flame = look.flame
    private val accessory = look.accessoryId
    private val headwear = look.accessory
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    private class Shape(val path: Path, val fill: Color?, val edge: Color?, val weight: Float) {
        constructor(data: String, fill: Color?, edge: Color?, weight: Float) :
            this(PathParser().parsePathString(data).toPath().asAndroidPath(), fill, edge, weight)
    }

    private fun piece(data: String, fill: Color, edge: Color? = ink, width: Float = 2.2f) =
        Shape(data, fill, edge, width)
    private fun line(data: String, color: Color, width: Float) = Shape(data, null, color, width)
    private fun dot(x: Float, y: Float, radius: Float, color: Color) =
        Shape(Path().apply { addCircle(x, y, radius, Path.Direction.CW) }, color, null, 0f)

    private fun Canvas.draw(shapes: List<Shape>) {
        for (i in shapes.indices) {
            val shape = shapes[i]
            if (shape.fill != null) {
                paint.style = Paint.Style.FILL
                paint.color = shape.fill.toArgb()
                drawPath(shape.path, paint)
            }
            if (shape.edge != null) {
                paint.style = Paint.Style.STROKE
                paint.color = shape.edge.toArgb()
                paint.strokeWidth = shape.weight
                drawPath(shape.path, paint)
            }
        }
    }

    // One ear leans out. Its mate has a little fold.
    private val earEdge = if (body.darkBody) body.outline else ink
    private val ears = if (accessory == "cat_ears") listOf(
        piece("M-54 -33 Q-66 -81 -56 -82 Q-49 -85 -19 -58 L-26 -32Z", body.swatch, earEdge),
        piece("M-50 -46 Q-56 -72 -52 -71 Q-47 -70 -33 -55Z", body.blush, null),
        piece("M24 -54 Q48 -87 55 -80 Q62 -74 53 -32 L30 -38Z", body.swatch, earEdge),
        piece("M35 -53 Q46 -69 51 -71 Q53 -61 48 -44Z", body.blush, null),
        piece("M42 -71 Q54 -89 58 -75 L60 -65 Q51 -65 42 -71Z", lerp(body.swatch, body.crown, 0.3f), earEdge),
    ) else emptyList()

    // Sheet 10. Attach the band to the dome and let only the loose fabric or leaf swing.
    // The saved "beret" ID is Director. Its pin and Sailor's anchor stay on the band.
    private class Hat(val band: List<Shape>, val loose: List<Shape>, val detail: List<Shape> = emptyList())
    private val hat = when (accessory) {
        "beret" -> Hat(
            band = listOf(
                piece("M-55 -38 C-44 -49 -23 -59 -5 -60 C-23 -57 -41 -48 -55 -36Z", Color(0x20773922), null),
                piece("M-59 -47 C-48 -61 -23 -69 -7 -67 Q-3 -60 -7 -60 C-23 -59 -44 -49 -54 -39 Q-59 -36 -59 -47Z", Color(0xFFA43C2E), null),
            ),
            loose = listOf(
                piece("M-57 -44 C-67 -38 -76 -45 -71 -57 C-64 -73 -44 -84 -28 -83 C-15 -83 -6 -77 -4 -70 Q-3 -66 -8 -65 C-29 -64 -43 -55 -57 -44Z", Color(0xFFE4634C), null),
                piece("M-71 -56 C-71 -46 -64 -45 -55 -50 Q-49 -53 -42 -55 Q-51 -48 -58 -43.5 C-68 -39 -74 -46 -71 -56Z", Color(0xFFC84B39), null),
                line("M-41 -81 Q-50 -73 -49 -64", Color(0xFFC44836), 1.65f),
                line("M-41 -81 Q-45 -85 -44 -89", Color(0xFFB24634), 4.3f),
            ),
            detail = listOf(
                piece("M-1.9 -34 Q0 -40 1.9 -34 C7 -12 11 -8 31 -2 Q37 0 31 2 C11 8 7 12 1.9 34 Q0 40 -1.9 34 C-7 12 -11 8 -31 2 Q-37 0 -31 -2 C-11 -8 -7 -12 -1.9 -34Z", Color(0xFFFFD884), null),
            ),
        )
        "nightcap" -> Hat(
            band = listOf(
                piece("M-64 -50 C-51 -65 -28 -74 -10 -73 C-3 -73 -2 -63 -9 -62 C-28 -60 -44 -53 -56 -41 C-62 -36 -69 -43 -64 -50Z", Color(0xFFAAC8E5), null),
                piece("M-61 -40 C-48 -52 -29 -60 -9 -62 C-28 -59 -44 -52 -55 -40 Q-58 -38 -61 -40Z", Color(0xFF86A9CC), null),
                line("M-59 -49 l2.6 3 M-53 -54.6 l2.4 3.1 M-46 -59 l2 3.4 M-38 -63 l1.5 3.5 M-29 -66 l1 3.6 M-20 -67.5 l.6 3.6 M-12 -68 l.2 3.5", Color(0xFF7394B5), 1.5f),
            ),
            loose = listOf(
                piece("M-9 -64 C-19 -85 -42 -96 -60 -86 C-76 -78 -80 -60 -77 -44 Q-76 -41 -73 -44 Q-69 -61 -55 -58 L-48 -53 Q-27 -65 -9 -64Z", Color(0xFF505F8E), null),
                piece("M-76 -44 C-75 -62 -63 -73 -45 -74 Q-52 -69 -50 -60 Q-68 -64 -73 -44Z", Color(0xFF364671), null),
                piece("M-41 -85 A6.6 6.6 0 1 0 -31 -78 Q-41 -77 -41 -85Z", Color(0xFFFFE4A2), null),
            ),
            detail = listOf(
                line("M-75 -47 L-74 -39", Color(0xFF35446C), 4f),
                dot(-74f, -37f, 9f, Color(0xFFF1B960)),
                piece("M-82.6 -35 Q-75 -30 -65 -38 Q-65 -30 -73 -28 Q-81 -28 -82.6 -35Z", Color(0xFFD69946), null),
            ),
        )
        "sailor" -> Hat(
            band = listOf(
                piece("M-59 -51 C-37 -67 15 -70 51 -58 Q53 -53 51 -45 C15 -57 -29 -57 -56 -38 Q-59 -43 -59 -51Z", Color(0xFF334B70), null),
                line("M-55 -49 C-31 -63 14 -66 47 -55", Color(0xFFACC7D8), 1.45f),
            ),
            loose = listOf(
                piece("M-53 -46 C-72 -49 -73 -66 -56 -76 C-38 -86 -24 -82 -9 -79 C10 -74 30 -79 47 -68 C58 -61 55 -55 47 -50 Q9 -69 -53 -46Z", Color(0xFFFBF2D9), null),
                line("M-36 -81 Q-46 -73 -44 -58 M28 -74 Q39 -69 38 -57", Color(0xFFD7CBAE), 1.7f),
            ),
            detail = listOf(
                dot(0f, 0f, 7.8f, Color(0xFF334B70)),
                line("M0 -3 V5 M-4 1 Q0 8 4 1 M-2.5 -1 H2.5", Color(0xFFF9CC75), 1.8f),
                dot(0f, -4.4f, 1.7f, Color(0xFFF9CC75)),
            ),
        )
        "acorn" -> Hat(
            band = listOf(
                line("M-21 -79 Q-28 -86 -25 -92", Color(0xFF80523A), 5f),
                piece("M-53 -46 C-54 -85 -7 -101 32 -73 Q42 -64 45 -52 Q1 -65 -53 -46Z", Color(0xFFAB6942), null),
                piece("M-46 -62 Q-38 -59 -35 -69 Q-28 -65 -23 -75 Q-18 -71 -13 -78 Q-14 -68 -22 -70 Q-29 -61 -34 -64 Q-41 -54 -46 -62Z", Color(0xFFD1935C), null),
                piece("M-58 -48 C-37 -66 9 -71 43 -59 Q51 -57 48 -47 C18 -59 -30 -57 -54 -39 Q-61 -37 -58 -48Z", Color(0xFF814C35), null),
            ),
            loose = listOf(
                piece("M-24 -81 C-32 -75 -41 -75 -43 -82 Q-54 -79 -58 -87 Q-69 -87 -72 -99 Q-61 -103 -53 -99 Q-49 -106 -42 -96 Q-33 -99 -24 -81Z", Color(0xFF93B164), null),
                line("M-25 -81 Q-47 -88 -60 -96", Color(0xFF647F48), 1.9f),
            ),
        )
        else -> null
    }

    private val ribbon = if (accessory == "sailor") listOf(
        piece("M-49 -51 Q-67 -27 -81 -25 L-74 -21 L-75 -15 Q-56 -20 -44 -43Z", Color(0xFFA33432), null),
        piece("M-48 -54 Q-69 -36 -87 -37 L-80 -31 L-83 -25 Q-62 -25 -48 -42Z", Color(0xFFD25141), null),
    ) else emptyList()

    private val crown = when (accessory) {
        "sprout" -> listOf(
            line("M-26 -60 Q-33 -71 -31 -83", ink, 5f),
            line("M-26 -60 Q-33 -71 -31 -83", Color(0xFF79AD53), 2.2f),
            piece("M-31 -77 C-46 -69 -59 -79 -60 -91 C-45 -94 -32 -90 -31 -77Z", Color(0xFF8FCE69)),
            piece("M-31 -78 C-34 -94 -21 -102 -11 -101 Q-10 -80 -31 -78Z", Color(0xFFBADD69)),
            line("M-50 -86 L-40 -81 M-25 -87 L-20 -93", Color(0xFF4F823E), 2f),
            piece("M-52 -95 Q-56 -102 -52 -105 Q-46 -101 -48 -96 Q-49 -93 -52 -95Z", Color(0xFF94E6E5)),
        )
        "halo" -> listOf(
            line("M-32 -96 C-32 -108 32 -108 32 -96 C32 -84 -32 -84 -32 -96Z", flame.outer, 6f),
            line("M-32 -96 C-32 -108 32 -108 32 -96 C32 -84 -32 -84 -32 -96Z", flame.core, 2.6f),
            piece("M22 -107 Q23 -99 30 -98 Q23 -97 22 -89 Q21 -97 14 -98 Q21 -99 22 -107Z", cream, null),
            line("M-39 -102 L-44 -105 M-36 -108 L-38 -114", flame.inner, 2.5f),
        )
        "bow" -> listOf(
            piece("M-37 -61 Q-49 -56 -56 -45 L-48 -46 L-44 -40 L-33 -60Z", Color(0xFFD03858)),
            piece("M-32 -63 Q-21 -64 -11 -54 L-20 -54 L-23 -48Z", Color(0xFFD03858)),
            piece("M-34 -63 C-58 -76 -65 -68 -55 -51 Q-49 -44 -34 -60Z", Color(0xFFFF7181)),
            piece("M-34 -63 C-29 -85 -16 -88 -12 -68 Q-11 -59 -34 -60Z", Color(0xFFFF7181)),
            line("M-46 -60 L-39 -61 M-29 -65 L-24 -70", Color(0xFFAF304C), 2.3f),
            piece("M-40 -64 Q-35 -71 -30 -68 Q-25 -61 -30 -57 Q-39 -53 -40 -64Z", Color(0xFFFFCD69)),
        )
        else -> emptyList()
    }

    private val frame = if (body.darkBody) Color(0xFFFFCF73) else ink
    private val specs = if (accessory == "glasses") listOf(
        line("M-41 -35 L-51 -37 M41 -35 L51 -37 M-11.5 -34 Q0 -40 11.5 -34", frame, 3.6f),
        piece("M-40 -34 C-40 -54 -11.5 -54 -11.5 -34 C-11.5 -13 -40 -13 -40 -34Z", Color(0x164EBECF), frame, 3.2f),
        piece("M11.5 -34 C11.5 -54 40 -54 40 -34 C40 -13 11.5 -13 11.5 -34Z", Color(0x164EBECF), frame, 3.2f),
        line("M-37 -40 L-33 -44 M15 -40 L19 -44 M-51 -37 L-48 -36 M51 -37 L48 -36", cream, 2.4f),
    ) else emptyList()

    // Keep the little cheek motifs outside the face's travel, including when wearing glasses.
    private val marks = if (accessory == "acorn") listOf(
        dot(37f, -17f, 1.6f, Color(0xFFBC8052)),
        dot(43f, -20f, 1.45f, Color(0xFFBC8052)),
    ) else when (look.bodyId) {
        "blossom" -> listOf(piece("M44 -20 C39 -26 47 -31 49 -25 C52 -32 59 -27 54 -21 L49 -17Z", Color(0xFFED7986), null))
        "matcha" -> listOf(line("M45 -22 l0.1 0 M51 -26 l0.1 0 M53 -20 l0.1 0", Color(0xFF719452), 3.6f))
        "cloud" -> listOf(piece("M44 -19 C38 -20 41 -26 45 -25 C46 -32 54 -29 53 -25 C60 -25 58 -18 53 -19Z", cream, null))
        "taro" -> listOf(line("M44 -19 L47 -25 M51 -19 L54 -25", Color(0xFFA279BB), 3.4f))
        "charcoal" -> listOf(piece("M48 -29 Q49 -23 55 -22 Q49 -21 48 -15 Q47 -21 41 -22 Q47 -23 48 -29Z", Color(0xFFFFD780), null))
        else -> emptyList()
    }

    private fun mouth(id: String, happy: Boolean): List<Shape> {
        val lip = body.mouthInk
        return when (id) {
            "adventure" -> listOf(
                piece(if (happy) "M-12 -28 Q0 -24 12 -30 C13 -10 -11 -9 -12 -28Z"
                      else "M-11 -27 Q1 -25 11 -29 C10 -16 -8 -15 -11 -27Z", ink, if (body.darkBody) cream else ink, 1.5f),
                piece("M-7 -26 L-2 -26 Q-2 -21 -6 -23Z M2 -26 L6 -27 Q6 -23 3 -23Z", cream, null),
                piece(if (happy) "M-7 -19 Q1 -24 8 -20 Q1 -13 -7 -19Z" else "M-5 -21 Q0 -24 5 -22 Q1 -18 -5 -21Z", body.blush, null),
            )
            "cat" -> if (happy) listOf(
                piece("M-9 -26 Q-4 -22 0 -28 Q5 -22 9 -26 Q7 -15 0 -15 Q-7 -15 -9 -26Z", ink, lip, 2f),
                piece("M-5 -19 Q0 -22 5 -19 Q0 -14 -5 -19Z", body.blush, null),
            ) else listOf(line("M-10 -27 Q-5 -18 0 -28 Q5 -18 10 -27", lip, 3.6f))
            "bean" -> listOf(
                piece(if (happy) "M-9 -28 Q0 -25 9 -28 C14 -22 6 -15 0 -15 C-8 -15 -12 -23 -9 -28Z"
                      else "M-7 -27 C-5 -30 8 -29 8 -25 C8 -16 -9 -16 -7 -27Z", ink, lip, 1.7f),
                piece(if (happy) "M-7 -20 Q0 -24 7 -20 Q0 -13 -7 -20Z" else "M-5 -22 Q0 -26 6 -22 Q0 -17 -5 -22Z", body.blush, null),
            )
            "tiny" -> listOf(line(if (happy) "M-6 -26 Q0 -16 6 -27" else "M-5 -24 Q2 -23 5 -27", lip, 3.4f))
            else -> emptyList()
        }
    }

    private val smile = mouth(look.smileId, false)
    private val laugh = mouth(look.smileId, true)

    init {
        // Fit wide smiles between the lenses once, before stroking, so line weights stay even.
        if (accessory == "glasses" && look.smileId != "tiny") {
            val fit = Matrix().apply { setScale(0.73f, 1f) }
            smile.forEach { it.path.transform(fit) }
            laugh.forEach { it.path.transform(fit) }
        }
    }

    private fun Canvas.drawRotated(shapes: List<Shape>, angle: Float, x: Float, y: Float) {
        val save = save()
        rotate(angle, x, y)
        draw(shapes)
        restoreToCount(save)
    }

    fun behind(canvas: Canvas, motion: Float) {
        canvas.draw(ears)
        if (ribbon.isNotEmpty()) canvas.drawRotated(ribbon, motion * 7f, -51f, -48f)
    }

    private fun Canvas.drawHat(hat: Hat, motion: Float, sx: Float, sy: Float) {
        val root = save()
        when (accessory) {
            "beret" -> {
                draw(hat.band)
                drawRotated(hat.loose, motion * 2.2f, -22f, -67f)
                translate(-29f, -64f)
                rotate(-19f)
                scale(0.153f, 0.153f)
                draw(hat.detail)
            }
            "nightcap" -> {
                val fold = save()
                rotate(motion * 2.3f, -27f, -68f)
                draw(hat.loose)
                rotate(motion * 13f, -75f, -46f)
                draw(hat.detail)
                restoreToCount(fold)
                draw(hat.band)
            }
            "sailor", "acorn" -> {
                val crown = save()
                scale(headwear.counterScale(sx), headwear.counterScale(sy), 0f, headwear.crownPivot)
                if (accessory == "sailor") {
                    drawRotated(hat.loose, motion * 0.7f, -12f, -65f)
                } else {
                    drawRotated(hat.loose, motion * 6f, -24f, -81f)
                }
                // Acorn's shell and brim are one piece. Sailor has a separate snug band.
                if (accessory == "acorn") draw(hat.band)
                restoreToCount(crown)
                if (accessory == "sailor") {
                    draw(hat.band)
                    translate(-33f, -54f)
                    rotate(-7f)
                    draw(hat.detail)
                }
            }
        }
        restoreToCount(root)
    }

    fun front(
        canvas: Canvas, clock: Float, calm: Boolean,
        motion: Float, sx: Float, sy: Float, markOffset: Float = 0f,
    ) {
        if (marks.isNotEmpty()) {
            val save = canvas.save()
            if (markOffset != 0f) canvas.translate(0f, markOffset)
            canvas.draw(marks)
            canvas.scale(-1f, 1f)
            canvas.draw(marks)
            canvas.restoreToCount(save)
        }
        if (hat != null) canvas.drawHat(hat, motion, sx, sy)
        if (crown.isEmpty()) return
        val save = canvas.save()
        if (!calm) when (accessory) {
            "sprout" -> canvas.rotate(sin(clock * 2.6f) * 5.5f, -26f, -60f)
            "halo" -> canvas.translate(0f, sin(clock * 2.2f) * 1.5f)
        }
        canvas.draw(crown)
        canvas.restoreToCount(save)
    }

    fun glasses(canvas: Canvas) = canvas.draw(specs)
    fun smile(canvas: Canvas, happy: Boolean) = canvas.draw(if (happy) laugh else smile)
}
