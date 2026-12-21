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
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin

/**
 * Cut-paper shapes in the same 136-unit frame as LumiArtwork. Compile only the selected
 * costume in drawWithCache. The body owns the ears and crown, the moving face owns the specs.
 */
internal class LumiCostume(look: LumiAppearance, private val body: LumiBodyPreset = look.body) {
    private val ink = Color(0xFF30212A)
    private val cream = Color(0xFFFFF3D6)
    private val flame = look.flame
    private val accessory = look.accessoryId
    private val headwear = look.accessory
    private val sides = look.earsId
    private val hasGlasses = look.hasGlasses
    private val lowBrim = look.lowBrim
    private val bookworm = look.eyewearId == "bookworm"
    private val bodySize = look.bodySize
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }

    private companion object {
        const val STAR = "M-1.9 -34 Q0 -40 1.9 -34 C7 -12 11 -8 31 -2 Q37 0 31 2 C11 8 7 12 1.9 34 Q0 40 -1.9 34 C-7 12 -11 8 -31 2 Q-37 0 -31 -2 C-11 -8 -7 -12 -1.9 -34Z"
    }

    private class Shape(val path: Path, val fill: Color?, val edge: Color?, val weight: Float) {
        constructor(data: String, fill: Color?, edge: Color?, weight: Float) :
            this(PathParser().parsePathString(data).toPath().asAndroidPath(), fill, edge, weight)
    }

    private fun piece(data: String, fill: Color, edge: Color? = ink, width: Float = 2.2f) =
        Shape(data, fill, edge, width)
    private fun paper(data: String, fill: Color) = Shape(data, fill, null, 0f)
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
    private val ears = if (sides == "cat_ears") listOf(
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
                paper(STAR, Color(0xFFFFD884)),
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
    private val specs = if (bookworm) listOf(
        line("M-41 -35 C-41 -44 -36 -49 -26.5 -49 C-17 -49 -12 -44.5 -12 -35 C-12 -25 -18 -19 -26.5 -19 C-35 -19 -41 -25 -41 -35Z",
            if (body.darkBody) frame else Color(0xFF523F36), 2.8f),
        line("M-40.7 -36.8 l-2.5 .1", Color(0xFFAD713B), 4.2f),
        line("M-35 -46.8 Q-32 -48.5 -28.6 -48.8", Color(0xFFD09351), 1.5f),
    ) else if (hasGlasses) listOf(
        line("M-41 -35 L-51 -37 M41 -35 L51 -37 M-11.5 -34 Q0 -40 11.5 -34", frame, 3.6f),
        piece("M-40 -34 C-40 -54 -11.5 -54 -11.5 -34 C-11.5 -13 -40 -13 -40 -34Z", Color(0x164EBECF), frame, 3.2f),
        piece("M11.5 -34 C11.5 -54 40 -54 40 -34 C40 -13 11.5 -13 11.5 -34Z", Color(0x164EBECF), frame, 3.2f),
        line("M-37 -40 L-33 -44 M15 -40 L19 -44 M-51 -37 L-48 -36 M51 -37 L48 -36", cream, 2.4f),
    ) else emptyList()

    private val bridge = if (bookworm) listOf(
        line("M-12 -35 Q0 -42 12 -35", Color(0xFFAD713B), 2.65f),
    ) else emptyList()

    // Only one motif per cheek. A crown takes precedence over ears, then the body colour.
    private val motif = when (accessory) {
        "acorn", "seedling", "marigold" -> accessory
        else -> sides
    }
    private val outfitMarks = when (motif) {
        "acorn" -> listOf(dot(37f, -17f, 1.6f, Color(0xFFBC8052)), dot(43f, -20f, 1.45f, Color(0xFFBC8052)))
        "seedling" -> listOf(
            dot(37f, -20f, 1.95f, Color(0xFFB47E59)), dot(44f, -23f, 1.7f, Color(0xFFB47E59)),
            dot(43f, -16f, 1.45f, Color(0xFFB47E59)),
        )
        "marigold" -> listOf(dot(38f, -18f, 1.7f, Color(0xFFB69060)), dot(44f, -21f, 1.3f, Color(0xFFB69060)))
        "catnap" -> listOf(line("M37 -21 l5 -2 M40 -16 l5 -1.5", Color(0xFFCF8673), 1.7f))
        "lop" -> listOf(line("M37 -19 l4 -1 M43 -18 l2 -.4", Color(0xFFD99785), 1.7f))
        "axolotl" -> listOf(
            dot(39f, -21f, 1.8f, Color(0xFFD88080)), dot(45f, -18f, 1.25f, Color(0xFFD88080)),
            dot(39f, -15f, 1.2f, Color(0xFFD88080)),
        )
        "pip" -> listOf(paper("M36 -21 q4 4 8 0 q-4 8 -8 0M42 -25 q3 3 6 0 q-3 7 -6 0", Color(0xFF68AD99)))
        "biscuit" -> listOf(paper("M36 -20 Q42 -24 47 -20 Q43 -16 36 -20Z", Color(0xFFDE9D70)))
        else -> emptyList()
    }
    private val marks = if (outfitMarks.isNotEmpty()) outfitMarks else when (look.bodyId) {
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
        if (hasGlasses && look.smileId != "tiny") {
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

    private inline fun Canvas.mirrored(drawSide: Canvas.(Boolean) -> Unit) {
        val state = save()
        drawSide(false)
        scale(-1f, 1f)
        drawSide(true)
        restoreToCount(state)
    }

    // Build only the chosen layers. The draw callback reuses the same paths even when
    // the two sides have different pivots, rotations or follow-through.
    private fun interface Layer {
        fun draw(canvas: Canvas, motion: Float, hop: LumiSpiralChoreo.Pose?)
    }

    private val back = when (sides) {
        "catnap" -> {
            val ear = listOf(
                paper("M-48 -10 C-62 -17 -63 -58 -57 -74 Q-51 -81 -30 -61 L-14 -53Z", body.swatch),
                paper("M-57 -43 Q-58 -62 -53 -68 Q-51 -71 -36 -57 L-35 -47Z", Color(0xFFE9A18A)),
                paper("M-53 -65 Q-47 -60 -46 -54 L-54 -49Z", Color(0xFFDF917C)),
            )
            Layer { c, motion, _ ->
                c.mirrored { right -> drawRotated(ear, motion * (if (right) 6.5f else 5f), -46f, -45f) }
            }
        }
        "hifi" -> {
            val band = listOf(
                line("M-67 -27 C-66 -58 -36 -69 0 -68", Color(0xFF475467), 7f),
                line("M-63 -46 Q-55 -60 -40 -63", Color(0xFF92A4B1), 2.1f),
            )
            Layer { c, _, _ -> c.mirrored { draw(band) } }
        }
        "lop" -> FoldedEar()
        "axolotl" -> {
            val gill = listOf(
                paper("M-50 -39 C-59 -41 -60 -53 -63 -61 C-64 -65 -69 -65 -70 -60 Q-73 -51 -67 -43 Q-78 -45 -83 -51 C-88 -55 -91 -50 -88 -44 Q-84 -35 -72 -33 Q-78 -28 -84 -28 C-90 -28 -89 -22 -82 -20 Q-71 -16 -53 -25Z", Color(0xFFED9194)),
                paper("M-53 -41 Q-63 -41 -67 -54 Q-68 -44 -62 -38 Q-77 -42 -81 -45 Q-78 -38 -66 -34 Q-71 -26 -79 -24 Q-70 -22 -58 -28Z",
                    if (body.swatch == VeraTokens.Ivory) Color(0xFFF8C4B6) else Color(0xFFF6B4B8)),
            )
            Layer { c, motion, _ -> c.mirrored { drawRotated(gill, motion * 4.6f, -55f, -33f) } }
        }
        "pip" -> {
            val horn = listOf(
                paper("M-20 -48 C-40 -48 -51 -67 -47 -82 Q-46 -87 -43 -82 C-37 -70 -25 -66 -20 -61 Q-16 -56 -20 -48Z", Color(0xFFE9B869)),
                paper("M-45 -68 Q-42 -73 -36 -73 L-33 -70 Q-40 -71 -44 -65Z", Color(0xFFCE934E)),
            )
            val fin = listOf(
                paper("M-52 -39 Q-68 -52 -81 -51 Q-85 -51 -83 -47 Q-78 -43 -77 -35 Q-78 -32 -80 -29 Q-80 -25 -76 -25 Q-70 -25 -69 -17 Q-61 -17 -51 -27Z", Color(0xFF549888)),
                paper("M-58 -34 L-76 -45 Q-72 -36 -73 -31 L-61 -26Z", Color(0xFF84C7AA)),
                line("M-74 -32 L-62 -31", Color(0xFF549888), 1.75f),
            )
            Layer { c, motion, _ ->
                c.mirrored {
                    drawRotated(horn, motion * 1.3f, -34f, -54f)
                    drawRotated(fin, motion * 5f, -58f, -33f)
                }
            }
        }
        "airmail" -> {
            val feathers = listOf(
                paper("M-2 4 C-14 8 -27 4 -23 -3 C-32 -4 -36 -11 -31 -15 C-39 -20 -41 -33 -35 -31 C-24 -24 -5 -30 2 -11Z", Color(0xFFFAF0D9)),
                paper("M-31 -15 Q-27 -12 -13 -11 Q-23 -8 -31 -15 M-23 -3 Q-16 -3 -10 -5 Q-16 0 -23 -3Z", Color(0xFFC6B08D)),
                paper("M-1 -14 Q-9 -19 -20 -18 Q-18 -13 -14 -12 Q-18 -10 -13 -8 L-4 -5Z", Color(0xFFECD5AF)),
            )
            Layer { c, motion, _ ->
                c.mirrored {
                    val state = save()
                    translate(-57f, -26f)
                    rotate(motion * 7f)
                    draw(feathers)
                    restoreToCount(state)
                }
            }
        }
        "biscuit" -> {
            val ear = listOf(
                dot(-45f, -57f, 18.7f, body.swatch), dot(-45f, -57f, 11.8f, Color(0xFFCA8B5A)),
                paper("M-55 -58 Q-49 -68 -39 -63 Q-47 -71 -54 -63Z", Color(0xFFAC6D48)),
            )
            Layer { c, motion, _ ->
                c.mirrored { right -> drawRotated(ear, motion * (if (right) 4.6f else 4f), -38f, -45f) }
            }
        }
        "luna" -> {
            val upper = listOf(
                paper("M-53 -23 Q-97 -29 -95 -65 C-95 -79 -69 -62 -57 -48 Q-49 -39 -53 -23Z", Color(0xFF4E9589)),
                paper("M-57 -30 Q-84 -31 -91 -58 Q-94 -69 -77 -58 Q-62 -49 -57 -30Z", Color(0xFF94C8A9)),
                paper(STAR, Color(0xFFFFEDAE)).apply {
                    path.transform(Matrix().apply {
                        setScale(.18f, .18f)
                        postRotate(-7f)
                        postTranslate(-79f, -48f)
                    })
                },
            )
            val lower = listOf(
                paper("M-56 -30 C-78 -43 -91 -33 -82 -19 Q-78 -14 -80 -9 Q-62 -8 -56 -30Z", Color(0xFF65A99C)),
                paper("M-61 -29 Q-78 -30 -77 -17 Q-69 -14 -61 -29Z", Color(0xFFB7D3A0)),
            )
            val feeler = listOf(
                line("M-20 -57 Q-23 -77 -36 -82", Color(0xFF749E85), 3.2f),
                dot(-36f, -82f, 3.2f, Color(0xFFECC768)),
            )
            val delayed = LumiSpiralChoreo.Pose()
            Layer { c, motion, hop ->
                val hopMs = hop?.hopMs ?: -1f
                // Sample the same size's hop instead of retaining the last rendered frame.
                val trailing = if (hop != null && hopMs >= 0f && hopMs < 1250f) {
                    sampleSpiralHop(hopMs - 30f, delayed, bodySize)
                    delayed.hatMotion * hop.hopStrength * (1f - smoothstep((hopMs - 1090f) / 160f))
                } else motion * .7f
                c.mirrored {
                    drawRotated(lower, trailing * 7f, -58f, -28f)
                    drawRotated(upper, motion * 4f, -58f, -32f)
                    drawRotated(feeler, motion * 6f, -21f, -58f)
                }
            }
        }
        else -> null
    }

    private val outer = when (sides) {
        "hifi" -> {
            val pad = listOf(
                paper("M-57 -45 C-63 -48 -69 -44 -72 -34 L-73 -14 Q-71 -5 -58 -6 C-51 -6 -52 -43 -57 -45Z", Color(0xFF364253)),
                paper("M-64 -42 Q-76 -43 -78 -29 L-78 -21 Q-77 -10 -68 -10 L-62 -10 Q-65 -25 -60 -40Z", Color(0xFF63778C)),
                line("M-63 -41 Q-68 -26 -65 -10", Color(0xFFE9AF55), 2.4f),
                line("M-72 -30 L-72 -22 M-69 -33 L-69 -20", Color(0xFFA8BECD), 1.45f),
            )
            Layer { c, motion, _ -> c.mirrored { drawRotated(pad, motion * 2.2f, -62f, -34f) } }
        }
        "airmail" -> {
            val clasp = listOf(
                paper("M-65 -33 Q-55 -35 -55 -27 Q-56 -19 -67 -21 Q-67 -27 -65 -33Z", Color(0xFF86AFC2)),
                dot(-61f, -27f, 4.95f, Color(0xFFDF9E4C)),
                paper(STAR, Color(0xFFFFF4CE)).apply {
                    path.transform(Matrix().apply { setScale(.096f, .096f); postTranslate(-61f, -27f) })
                },
            )
            Layer { c, _, _ -> c.mirrored { draw(clasp) } }
        }
        else -> null
    }

    // Lop has a pinned root and moving fold. Reuse the same two paths for the shared
    // edge of the turned flap and the contact shadow clipped to its pink lining.
    private inner class FoldedEar : Layer {
        private val tall = listOf(
            paper("M24 -48 C26 -71 28 -102 40 -106 C56 -111 57 -76 47 -43Z", body.swatch),
            paper("M32 -61 C34 -74 34 -96 42 -97 C49 -97 48 -76 42 -55Z", Color(0xFFE9AF9C)),
        )
        private val base = listOf(
            paper("M-55 -34 C-51 -49 -62 -69 -54 -76 C-46 -85 -33 -73 -24 -49Z", body.swatch),
            paper("M-51 -45 C-52 -55 -49 -66 -44 -67 Q-39 -66 -36 -55 L-38 -48Z", Color(0xFFE9AF9C)),
        )
        private val contact = listOf(Shape(Path(), Color(0x4DAC6A48), null, 0f))
        private val flap = listOf(Shape(Path(), body.swatch, null, 0f))
        private val points = FloatArray(16)

        override fun draw(canvas: Canvas, motion: Float, hop: LumiSpiralChoreo.Pose?) {
            canvas.drawRotated(tall, -motion * 5f, 35f, -51f)
            canvas.draw(base)
            val angle = motion * 5.1f * (Math.PI / 180).toFloat()
            fun pt(i: Int, x: Float, y: Float, k: Float = 1f) {
                val a = k * angle
                val dx = x + 47f
                val dy = y + 69f
                points[i] = -47f + minOf(0f, motion) * 1.38f * k + dx * cos(a) - dy * sin(a)
                points[i + 1] = -69f + dx * sin(a) + dy * cos(a)
            }
            pt(0, -65f, -75f, .4f)
            pt(2, -75f, -61f, .88f)
            pt(4, -76f, -52f)
            pt(6, -78f, -38f)
            pt(8, -63f, -39f)
            pt(10, -58f, -51f, .72f)
            pt(12, -54f, -59f, .5f)
            pt(14, -49f, -64f, .24f)
            val fold = flap[0].path
            fold.rewind()
            fold.moveTo(-55f, -79f)
            fold.cubicTo(points[0], points[1], points[2], points[3], points[4], points[5])
            fold.cubicTo(points[6], points[7], points[8], points[9], points[10], points[11])
            fold.cubicTo(points[12], points[13], points[14], points[15], -43f, -63f)
            fold.quadTo(-38f, -62f, -35f, -57f)
            contact[0].path.apply {
                set(fold)
                cubicTo(-45f, -64f, -49f, -54f, -57f, -47f)
                lineTo(-66f, -46f)
                close()
            }
            fold.quadTo(-32f, -53f, -31f, -55f)
            fold.cubicTo(-36f, -74f, -46f, -82f, -55f, -79f)
            fold.close()
            val state = canvas.save()
            canvas.clipPath(base[0].path)
            canvas.draw(contact)
            canvas.restoreToCount(state)
            canvas.draw(flap)
        }
    }

    private val decoration = when (accessory) {
        "seedling" -> {
            val tall = listOf(
                paper("M-35 -68 C-43 -81 -30 -95 -16 -98 C-11 -82 -20 -70 -35 -68Z", Color(0xFFB4CD78)),
                line("M-34 -70 Q-31 -79 -24 -87", Color(0xFF78984B), 1.55f),
            )
            val near = listOf(
                paper("M-30 -69 C-44 -65 -56 -72 -62 -87 C-43 -91 -30 -82 -30 -69Z", Color(0xFF86AB63)),
                line("M-48 -81 Q-39 -78 -33 -71", Color(0xFF638144), 1.55f),
                paper("M-31 -60 Q-32 -69 -38 -75 Q-34 -75 -32 -72 Q-31 -76 -28 -78 Q-31 -71 -28 -61 Q-29 -59 -31 -60Z", Color(0xFF608247)),
            )
            val root = listOf(paper("M-36 -60 Q-30 -64 -23 -63 Q-27 -59 -35 -57Z", body.swatch))
            Layer { c, motion, hop ->
                val hopMs = hop?.hopMs ?: -1f
                val dt = (hopMs - 720f).coerceAtLeast(0f)
                val wave = (hop?.hopStrength ?: 0f) * sin(dt / 52f) * exp(-dt / 143f) * (1f - smoothstep((hopMs - 1040f) / 200f))
                val state = c.save()
                c.rotate(-motion * 9f, -30f, -61f)
                c.drawRotated(tall, motion * 2f + wave * 2f, -33f, -70f)
                c.draw(near)
                c.restoreToCount(state)
                c.draw(root)
            }
        }
        "matinee" -> {
            val loop = listOf(
                paper("M-1 -3 C-6 -10 -15 -17 -20 -15 C-25 -13 -25 5 -21 10 Q-18 14 -10 10 L-1 4Z", Color(0xFFCA4950)),
                paper("M-21 9 Q-18 3 -4 1 Q-15 0 -19 3 Q-22 6 -21 9Z", Color(0xFF99303F)),
                paper("M-20 -14 Q-15 -17 -7 -8 Q-13 -11 -20 -10Z", Color(0xFFE96764)),
                line("M-10 -4 L-4 -1", Color(0xFFA73542), 1.55f),
            )
            val tail = listOf(paper("M-5 0 Q-9 6 -14 15 L-7 14 L-4 17 L2 3Z", Color(0xFFA73446)))
            val brooch = listOf(
                paper("M-5 -5 Q0 -7 5 -5 Q7 1 4 6 Q0 8 -5 5 Q-7 0 -5 -5Z", Color(0xFFE86261)),
                paper(STAR, Color(0xFFFFE09A)).apply {
                    path.transform(Matrix().apply { setScale(.112f, .112f) })
                },
            )
            Layer { c, motion, _ ->
                val state = c.save()
                c.translate(-43f, -59f)
                c.rotate(-25f)
                val tails = c.save()
                c.rotate(motion * 3f)
                c.draw(tail)
                c.scale(-.85f, .85f)
                c.draw(tail)
                c.restoreToCount(tails)
                c.drawRotated(loop, motion * 3.2f, 0f, 0f)
                val right = c.save()
                c.rotate(-motion * 4f)
                c.scale(-1f, .96f)
                c.draw(loop)
                c.restoreToCount(right)
                c.draw(brooch)
                c.restoreToCount(state)
            }
        }
        "marigold" -> {
            val leaf = listOf(
                paper("M-46 -58 Q-39 -75 -13 -78 Q-16 -59 -40 -57Z", Color(0xFF7EA76C)),
                line("M-46 -58 Q-33 -67 -22 -72", Color(0xFF547E51), 1.8f),
            )
            val flower = buildList {
                repeat(6) { i ->
                    val petal = paper("M0 -2 C-8 -6 -9 -16 -3 -19 C3 -22 8 -16 6 -10 Q5 -5 0 -2Z",
                        if (i % 2 == 0) Color(0xFFF5AF43) else Color(0xFFFFCB60))
                    petal.path.transform(Matrix().apply { setRotate(i * 60f + 12f) })
                    add(petal)
                }
                add(dot(0f, 0f, 7.6f, Color(0xFFC47D33)))
                add(dot(0f, -1f, 6.6f, Color(0xFFFFEBAC)))
            }
            Layer { c, motion, _ ->
                c.drawRotated(leaf, -motion * 5.5f, -39f, -57f)
                val state = c.save()
                c.translate(-48f, -59f)
                c.rotate(motion * 4f)
                c.scale(.9f, .9f)
                c.draw(flower)
                c.restoreToCount(state)
            }
        }
        else -> null
    }

    fun behind(canvas: Canvas, motion: Float, hop: LumiSpiralChoreo.Pose? = null) {
        back?.draw(canvas, motion, hop)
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
        hop: LumiSpiralChoreo.Pose? = null,
    ) {
        if (marks.isNotEmpty()) {
            val state = canvas.save()
            canvas.translate(0f, markOffset)
            canvas.mirrored {
                val mark = save()
                // Keep the motifs between the frames and the ears as the cheeks rise.
                if (outer != null || hasGlasses) {
                    if (outer != null) {
                        translate(if (hasGlasses) 48f else 44f, -15f)
                        scale(.56f, .64f)
                    } else {
                        translate(51f, -19f)
                        scale(.66f, .8f)
                    }
                    translate(if (outfitMarks.isEmpty()) -49f else -41f, 21f)
                }
                draw(marks)
                restoreToCount(mark)
            }
            canvas.restoreToCount(state)
        }
        outer?.draw(canvas, motion, hop)
        decoration?.draw(canvas, motion, hop)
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

    // On Android the entire face follows the gaze. End each arm inside the narrowest
    // cheek, so a sideways glance never leaves the frame floating off the temple.
    private val arms = if (bookworm) listOf(
        line("M-51 -36 Q-47 -37 -41 -36", if (body.darkBody) frame else Color(0xFF523F36), 2.3f),
    ) else emptyList()

    fun glasses(canvas: Canvas) {
        val save = canvas.save()
        if (lowBrim) canvas.scale(1f, .79f, 0f, -33f)
        if (bookworm) {
            canvas.draw(bridge)
            canvas.mirrored {
                draw(arms)
                draw(specs)
            }
        } else canvas.draw(specs)
        canvas.restoreToCount(save)
    }
    fun smile(canvas: Canvas, happy: Boolean) = canvas.draw(if (happy) laugh else smile)
}
