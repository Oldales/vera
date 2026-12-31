package com.notdxbi.dxbi.tv.phone.ui

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.view.View
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogWindowProvider
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.shared.TicketArt
import com.notdxbi.dxbi.tv.phone.ui.shared.TicketGrain
import com.notdxbi.dxbi.tv.phone.ui.shared.TicketPaper
import com.notdxbi.dxbi.tv.phone.ui.shared.TicketRip
import com.notdxbi.dxbi.tv.phone.ui.shared.TicketShape
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTicketFlight
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.ticketFace
import com.notdxbi.dxbi.tv.phone.ui.shared.ticketFibres
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlin.math.min

/** What is printed on a stream's ticket */
internal class TicketWords(
    /** On the stub: "4K" with "HDR" under it; none: the play mark */
    val quality: String?, val under: String,
    val title: String, val facts: AnnotatedString,
    /** The facts of one that didn't play, its quality with them: the stub that said it is gone */
    val spent: String,
    /** Where it is from, and what its file is called on the lines under that */
    val file: String,
    val notes: List<String> = emptyList(),
    /** A way it isn't what it says, such as filmed off a screen */
    val poor: Boolean = false,
)

/** What a tap needs to rip it: the name for the loading screen, and the line under that */
internal class TicketTrip(val name: String, val line: String)

private fun heading(size: Float, tight: Float, line: Float = 1.15f) =
    TextStyle(fontFamily = VeraHeading, fontWeight = FontWeight.Bold, fontSize = size.sp, letterSpacing = tight.em, lineHeight = line.em)
private fun words(size: Float, weight: FontWeight = FontWeight.Medium) =
    TextStyle(fontFamily = VeraUi, fontWeight = weight, fontSize = size.sp, lineHeight = 1.3.em, fontFeatureSettings = "tnum")

/** The ticket's words where the list has them, so the same can be printed on the one that rips */
private class TicketPrint {
    var root: LayoutCoordinates? = null
    /** Around the press's own scale: where the ticket lies at rest */
    var place: LayoutCoordinates? = null
    val lines = LinkedHashMap<String, Line>()

    class Line(var text: TextLayoutResult? = null, var at: LayoutCoordinates? = null, var alpha: Float = 1f)

    fun line(key: String) = lines.getOrPut(key) { Line() }
}

@Composable
private fun TicketPrint.Printed(key: String, text: AnnotatedString, style: TextStyle, modifier: Modifier = Modifier, alpha: Float = 1f, maxLines: Int = 1) {
    val line = remember(key) { line(key) }
    androidx.compose.runtime.DisposableEffect(key) { onDispose { lines.remove(key) } }
    line.alpha = alpha
    Text(
        text, modifier.onGloballyPositioned { line.at = it },
        style = style.copy(color = style.color.copy(alpha = alpha)), maxLines = maxLines, overflow = TextOverflow.Ellipsis, onTextLayout = { line.text = it },
    )
}

/**
 * A stream as a paper ticket. [seed]: how it tears, the same each time. [torn]: it didn't play, so its stub is gone.
 * [trip]: with one, a tap rips it and [onTap] gets the flight; the stream is asked for at once all the same.
 */
@Composable
internal fun StreamTicket(
    words: TicketWords, look: TicketPaper, seed: Int, torn: Boolean, trip: TicketTrip?, busy: () -> Boolean, onTap: (VeraTicketFlight?) -> Unit,
    modifier: Modifier = Modifier, stubIcon: ImageVector? = null, tapLabel: String? = null, menu: (@Composable BoxScope.() -> Unit)? = null,
) {
    val view = LocalView.current
    val density = LocalDensity.current
    val calm = VeraCalm.current()
    val measurer = rememberTextMeasurer(cacheSize = 2)
    val print = remember { TicketPrint() }
    val touch = remember { MutableInteractionSource() }
    val focused by touch.collectIsFocusedAsState()
    // (drawn once for all of them, off the main thread: until then the paper is plain)
    val grain by produceState<Boolean>(false) { withContext(Dispatchers.Default) { TicketGrain.picture }; value = true }
    val paper = if (torn) look.spent else look
    // (the drawing is the same in every language, its stub on the left)
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Box(modifier.onGloballyPositioned { print.place = it }) {
            Box(
                Modifier.fillMaxWidth().veraPress(.98f).onGloballyPositioned { print.root = it }
                    .drawWithCache {
                        val px = this.density
                        val shape = TicketShape(size.width / px, size.height / px, seed, px)
                        val outline = if (torn) shape.kept else shape.whole
                        val brush = if (grain) TicketGrain.brush(px) else null
                        onDrawBehind {
                            translate(0f, 1.2f * px) { drawPath(outline, Color.Black, alpha = .45f) }
                            ticketFace(outline, paper, brush, size.width, size.height, if (torn) 0f else TicketRip.STUB * px)
                            if (torn) ticketFibres(shape, paper, kept = true, px, strong = false)
                        }
                    }
                    .clickable(touch, indication = null, onClickLabel = tapLabel) {
                        if (busy()) return@clickable
                        // (no memory for its pictures: it doesn't rip, and the stream starts all the same)
                        onTap(trip?.let { try { print.leave(it, look, seed, torn, calm, view, density, measurer) } catch (_: OutOfMemoryError) { null } })
                    }
                    .then(if (focused) Modifier.border(2.dp, VeraTokens.Ivory, RoundedCornerShape(VeraRadius.Control)) else Modifier),
            ) {
                Row(Modifier.fillMaxWidth().heightIn(min = TicketRip.LEAST.dp).height(IntrinsicSize.Min)) {
                    Column(Modifier.width(TicketRip.STUB.dp).fillMaxHeight(), Arrangement.Center, Alignment.CenterHorizontally) {
                        when {
                            torn -> Column(Modifier.padding(end = 6.dp), Arrangement.spacedBy(5.dp), Alignment.CenterHorizontally) {
                                Icon(VeraUiIcons.Refresh, null, Modifier.size(20.dp), tint = VeraTokens.SwitchKnobOff)
                                Text("Retry", style = words(11.5f).copy(color = VeraTokens.SwitchKnobOff), maxLines = 1)
                            }
                            words.quality != null -> print.StubWords(words, paper.ink)
                            stubIcon != null -> Icon(stubIcon, null, Modifier.size(30.dp), tint = paper.ink)
                            else -> Spacer(Modifier.size(30.dp).drawWithCache { onDrawBehind { translate(size.width / 2, size.height / 2) { playMark(paper.ink, this@drawWithCache.density) } } })
                        }
                    }
                    Column(Modifier.weight(1f).fillMaxHeight().padding(start = 17.dp, end = 14.dp, top = 10.dp, bottom = 10.dp), Arrangement.Center) {
                        print.Printed("title", AnnotatedString(words.title), heading(17f, -.012f).copy(color = if (words.poor) paper.bad else paper.ink), Modifier.padding(end = 16.dp)) // (the ⋮ is beside it)
                        val facts = if (torn) AnnotatedString(words.spent) else words.facts
                        if (facts.isNotEmpty()) print.Printed("facts", facts, words(12.5f).copy(color = paper.ink), Modifier.padding(top = 4.dp), alpha = .86f, maxLines = 2)
                        // (a long name goes on after one of its dots, not in the middle of a word)
                        if (words.file.isNotEmpty()) print.Printed("file", AnnotatedString(words.file.replace(".", ".\u200B")), words(11f, FontWeight.Normal).copy(color = paper.ink), Modifier.padding(top = 6.dp), alpha = if (torn) .86f else .76f, maxLines = 4)
                        words.notes.forEachIndexed { i, note ->
                            print.Printed("note$i", AnnotatedString(note), words(11f).copy(color = paper.ink), Modifier.padding(top = 3.dp), alpha = .8f, maxLines = 2)
                        }
                    }
                }
            }
            if (menu != null) menu()
        }
    }
}

@Composable
private fun TicketPrint.StubWords(words: TicketWords, ink: Color) {
    // (the stub stays as wide with larger text: its words grow only as far as they fit)
    val scale = LocalDensity.current.fontScale
    val quality = words.quality.orEmpty()
    val small = quality.length > 2
    val most = min(1f, (if (small) 1f else 1.15f) / scale)
    Printed("quality", AnnotatedString(quality), heading((if (small) 17f else 28f) * most, -.02f, 1.05f).copy(color = ink, textAlign = TextAlign.Center))
    for ((i, w) in words.under.split(' ').filter { it.isNotEmpty() }.withIndex()) {
        Printed("under$i", AnnotatedString(w), words(10f * min(1f, 1.3f / scale), FontWeight.Bold).copy(color = ink, lineHeight = 1.2.em), if (i == 0) Modifier.padding(top = 1.dp) else Modifier, alpha = .82f)
    }
}

/** The play mark about the middle of where it's drawn, 22 by 28 dp */
private fun DrawScope.playMark(ink: Color, px: Float) {
    val way = Path().apply { moveTo(-9 * px, -14 * px); lineTo(13 * px, 0f); lineTo(-9 * px, 14 * px); close() }
    drawPath(way, ink)
    drawPath(way, ink, style = Stroke(3 * px, join = StrokeJoin.Round))
}

/** The ticket goes: its pictures are made and the screen is kept as it is now */
private fun TicketPrint.leave(trip: TicketTrip, look: TicketPaper, seed: Int, again: Boolean, calm: Boolean, view: View, density: Density, measurer: TextMeasurer): VeraTicketFlight? {
    val place = place?.takeIf { it.isAttached } ?: return null
    val app = view.context.activity()?.window ?: return null
    val px = density.density
    val w = place.size.width
    val h = place.size.height
    val corner = IntArray(2).also(app.decorView::getLocationOnScreen).let { Offset(it[0].toFloat(), it[1].toFloat()) }
    // (the sheet is a window of its own: everything is put where the app's window has it)
    val at = place.positionOnScreen() - corner
    val seen = place.boundsInWindow().translate(at - place.positionInWindow())
    val flight = VeraTicketFlight(trip.name, h / px, at, seen, again)
    // the words are drawn here, where the list may be drawing them too; the paper elsewhere
    val printed = page(w, h, density) { printedWords(this@leave, look, again, w, h, px) }
    val name = page(w, h, density) {
        val wide = Constraints(maxWidth = (w - (TicketRip.STUB + 17 + 16) * px).toInt().coerceAtLeast(1))
        val top = measurer.measure(trip.name, heading(20f, -.02f).copy(color = look.ink), TextOverflow.Ellipsis, maxLines = 2, constraints = wide)
        val line = measurer.measure(trip.line, words(12.5f).copy(color = look.ink), TextOverflow.Ellipsis, maxLines = 1, constraints = wide)
        val left = (TicketRip.STUB + 17) * px
        val y = (h - top.size.height - 3 * px - line.size.height) / 2
        drawText(top, topLeft = Offset(left, y))
        drawText(line, topLeft = Offset(left, y + top.size.height + 3 * px), alpha = .85f)
    }
    val sheet = (view.parent as? DialogWindowProvider)?.window
    flight.prepare(calm, listOfNotNull(app, sheet)) { TicketArt(TicketShape(w / px, h / px, seed, px), look, px, printed, name) }
    return flight
}


private fun DrawScope.printedWords(print: TicketPrint, look: TicketPaper, again: Boolean, w: Int, h: Int, px: Float) {
    val root = print.root?.takeIf { it.isAttached } ?: return
    if (!again && print.lines["quality"] == null) translate(TicketRip.STUB / 2 * px, h / 2f) { playMark(look.ink, px) }
    for (line in print.lines.values) {
        val text = line.text ?: continue
        val at = line.at?.takeIf { it.isAttached } ?: continue
        drawText(text, topLeft = root.localPositionOf(at, Offset.Zero))
    }
}

private fun page(w: Int, h: Int, density: Density, draw: DrawScope.() -> Unit): Bitmap {
    val out = Bitmap.createBitmap(w.coerceAtLeast(1), h.coerceAtLeast(1), Bitmap.Config.ARGB_8888)
    CanvasDrawScope().draw(density, LayoutDirection.Ltr, Canvas(out.asImageBitmap()), Size(out.width.toFloat(), out.height.toFloat()), draw)
    return out
}

private tailrec fun Context.activity(): Activity? = when (this) { is Activity -> this; is ContextWrapper -> baseContext.activity(); else -> null }

/** What a stream's ticket says. [best]: Vera's pick; [onTv]: how it plays there, while a TV is connected */
internal fun StreamOption.ticketWords(best: Boolean, look: TicketPaper, onTv: String? = null): TicketWords {
    val from = listOf(provider, site, addon).filter { it.isNotBlank() }.distinct()
    val kind = when (source) { "", "Other" -> null; "WEB" -> "Web"; "CAM" -> "Filmed in a cinema"; else -> source }
    val title = listOfNotNull(kind, "torrent".takeIf { torrent }).joinToString(" ").replaceFirstChar { it.uppercase() }
    val plain = listOfNotNull(
        codec.ifEmpty { null }, sizeText, langs.filterNot { it.startsWith("Not listed") }.takeIf { it.isNotEmpty() }?.joinToString(", "),
        seeds.takeIf { it >= 0 }?.let { "$it seeds" },
    )
    return TicketWords(
        quality, if (dv) "Dolby Vision" else if (hdr) "HDR" else "", title.ifEmpty { from.firstOrNull() ?: "Stream" },
        ticketFacts(
            listOfNotNull(
                "Best pick".takeIf { best }?.let { it to look.ink },
                "Clip".takeIf { clip }?.let { it to look.bad }, // (REV 146: too short or small to be the film)
                "Preferred".takeIf { veraPrefer }?.let { it to look.ink }, // (Vera: Settings → Streams)
                if (instant) "Instant" to look.good else if (pending) "Not cached" to look.bad else null,
            ),
            plain,
        ),
        (listOf(DIDNT_PLAY, qualityLine()) + plain).filter { it.isNotEmpty() }.joinToString(" · "),
        listOf(from.joinToString(" · "), filename).filter { it.isNotBlank() }.joinToString("\n"),
        listOfNotNull(onTv, "Upscaled, high frame rate or 3D: may not look as good as it says".takeIf { lesser }),
        poor = source == "CAM",
    )
}

/** Vera's own pick, on top of the list */
internal fun StreamOption.bestWords(title: String, look: TicketPaper): TicketWords {
    val plain = listOfNotNull(label, provider, sizeText).filter { it.isNotBlank() }
    return TicketWords(null, "", title, ticketFacts(listOfNotNull(("Instant" to look.good).takeIf { instant }), plain), (listOf(DIDNT_PLAY) + plain).joinToString(" · "), filename)
}

private const val DIDNT_PLAY = "Didn’t play"

/** "4K HDR"; nothing for a quality that isn't known */
private fun StreamOption.qualityLine(): String =
    listOf(quality.takeIf { it != "?" }.orEmpty(), if (dv) "Dolby Vision" else if (hdr) "HDR" else "").filter { it.isNotEmpty() }.joinToString(" ")

/** The loading screen's line under the name: "4K HDR · First Addon" */
internal fun StreamOption.ticketLine(): String =
    listOf(qualityLine(), provider).filter { it.isNotBlank() }.joinToString(" · ")

private fun ticketFacts(marks: List<Pair<String, Color>>, plain: List<String>) = buildAnnotatedString {
    marks.forEach { (text, colour) ->
        if (length > 0) append(" · ")
        pushStyle(SpanStyle(color = colour, fontWeight = FontWeight.Bold)); append(text); pop()
    }
    plain.forEach { if (length > 0) append(" · "); append(it) }
}
