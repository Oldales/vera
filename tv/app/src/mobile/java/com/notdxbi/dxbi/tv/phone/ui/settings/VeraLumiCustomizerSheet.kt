package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.VeraHeading
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiAppearance
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiBodySize
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiCatalog
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiStageArt
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiStagePhysics
import com.notdxbi.dxbi.tv.phone.ui.shared.drawLumiModularEye
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiStageReaction
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLumiFlareStage
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLumiSpiralStage
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLumiStage
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress

private enum class LumiSlot(val label: String) {
    Colour("Body"), Size("Size"), Head("Headwear"), Sides("Ears & wings"),
    Specs("Eyewear"), Flame("Flame"), Eyes("Eyes"), Smile("Smile");

    // Crop the selected part in the row. The stage above always shows the complete look.
    fun samples(look: LumiAppearance): List<Pair<String, LumiAppearance>> {
        val bare = LumiAppearance(bodyId = look.bodyId, sizeId = look.sizeId, flameId = look.flameId)
        return when (this) {
            Colour -> LumiCatalog.BODIES.map { it.label to bare.copy(bodyId = it.id) }
            Size -> LumiBodySize.entries.map { it.label to bare.copy(sizeId = it.id) }
            Flame -> LumiCatalog.FLAMES.map { it.label to bare.copy(flameId = it.id) }
            Eyes -> LumiCatalog.EYES.map { it.label to bare.copy(eyeId = it.id) }
            Smile -> LumiCatalog.SMILES.map { it.label to bare.copy(smileId = it.id) }
            Head -> LumiCatalog.ACCESSORIES.map { it.label to bare.copy(accessoryId = it.id) }
            Sides -> LumiCatalog.EARS.map { it.label to bare.copy(earsId = it.id) }
            Specs -> LumiCatalog.EYEWEAR.map { it.label to bare.copy(eyewearId = it.id) }
        }
    }

    fun applyTo(look: LumiAppearance, sample: LumiAppearance) = when (this) {
        Colour -> look.copy(bodyId = sample.bodyId)
        Size -> look.copy(sizeId = sample.sizeId)
        Flame -> look.copy(flameId = sample.flameId)
        Eyes -> look.copy(eyeId = sample.eyeId)
        Smile -> look.copy(smileId = sample.smileId)
        Head -> look.withHeadwear(sample.accessoryId)
        Sides -> look.withEars(sample.earsId)
        Specs -> look.copy(eyewearId = sample.eyewearId)
    }
}

/**
 * Interactive Projection Darkroom customizer for Lumi (Settings -> Look & sound -> Customize Lumi).
 * Shows a live 120fps preview stage where changes apply immediately and taps trigger reactions / replay.
 */
@Composable
internal fun LumiCustomizerSheet(
    appearance: LumiAppearance,
    onChange: (LumiAppearance) -> Unit,
    onDismiss: () -> Unit,
) {
    val view = LocalView.current
    val calm = VeraCalm.current()
    val startScreenStyle by VeraLook.startScreenStyle
    val previewClassic = startScreenStyle == "lumi"
    val previewSpiral = startScreenStyle == "lumi_spiral"
    var activeTab by remember { mutableStateOf(LumiSlot.Colour) }
    val previewPhysics = remember(previewClassic, previewSpiral) {
        LumiStagePhysics(flareMode = !previewClassic && !previewSpiral, spiralMode = previewSpiral).apply {
            // Start settled so the user immediately sees Lumi clearly while editing, and can tap Replay anytime
            setPreviewState(LumiStageReaction.Awe, 0.5f)
        }
    }

    // Replay the preview when the viewer changes the light palette.
    LaunchedEffect(appearance.flameId) {
        if (!calm && activeTab == LumiSlot.Flame) {
            previewPhysics.replayIntro()
        }
    }

    SettingSheet(onDismiss = onDismiss) {
        Column(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState()),
        ) {
            // Reserve the Reset target before the first choice so the sheet stays put.
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .padding(horizontal = Gutter),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    "Customise Lumi",
                    color = Dx.Text,
                    fontFamily = VeraHeading,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 20.sp,
                    modifier = Modifier.semantics { heading() },
                )
                if (!appearance.isDefault) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .clip(RoundedCornerShape(VeraRadius.Control))
                            .veraPress()
                            .clickable(role = Role.Button) {
                                VeraHaptics.tick(view)
                                onChange(LumiAppearance.Default)
                            }
                            .padding(horizontal = VeraSpace.xs),
                    ) {
                        Box(
                            Modifier
                                .clip(RoundedCornerShape(VeraRadius.Control))
                                .background(VeraTokens.ChipBg)
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                        ) {
                            Text("Reset", color = Dx.Text, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }

            Spacer(Modifier.height(VeraSpace.md))

            // Live 120fps interactive preview stage
            Box(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Gutter)
                    .height(256.dp)
                    .clip(RoundedCornerShape(VeraRadius.Hero))
                    .background(VeraTokens.ObsidianGround)
                    .border(1.dp, VeraTokens.Hairline, RoundedCornerShape(VeraRadius.Hero)),
            ) {
                if (previewClassic) {
                    VeraLumiStage(
                        physics = previewPhysics,
                        apertureIntensity = 1f,
                        calm = calm,
                        appearance = appearance,
                        consumeDrag = true,
                        modifier = Modifier.fillMaxSize(),
                    )
                } else if (previewSpiral) {
                    VeraLumiSpiralStage(
                        physics = previewPhysics,
                        apertureIntensity = 1f,
                        calm = calm,
                        appearance = appearance,
                        consumeDrag = true,
                        modifier = Modifier.fillMaxSize(),
                    )
                } else {
                    VeraLumiFlareStage(
                        physics = previewPhysics,
                        apertureIntensity = 1f,
                        calm = calm,
                        appearance = appearance,
                        consumeDrag = true,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                // Quiet hint top-left
                Text(
                    "Tap Lumi to react",
                    color = VeraTokens.TextTertiary,
                    fontSize = 11.sp,
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.md),
                )
                // Replay button top-right (48dp touch target wrapper around compact visual pill)
                if (!calm) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            .clickable(role = Role.Button) {
                                VeraHaptics.tick(view)
                                previewPhysics.replayIntro()
                            }
                            .padding(VeraSpace.sm),
                    ) {
                        Box(
                            Modifier
                                .clip(CircleShape)
                                .background(VeraTokens.GlassButton)
                                .border(1.dp, VeraTokens.BorderSubtle, CircleShape)
                                .veraPress()
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                        ) {
                            Text("Replay", color = VeraTokens.Ivory, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }

            // Helpful one-tap switch when Video loading screen is still on Cinema backdrop
            if (startScreenStyle == "cinema") {
                Spacer(Modifier.height(VeraSpace.md))
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Gutter)
                        .clip(RoundedCornerShape(VeraRadius.Control))
                        .background(VeraTokens.ChipBg)
                        .border(1.dp, VeraTokens.Hairline, RoundedCornerShape(VeraRadius.Control))
                        .padding(start = VeraSpace.md, end = VeraSpace.sm, top = VeraSpace.xs, bottom = VeraSpace.xs),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        "Loading screen is Cinema backdrop",
                        color = Dx.Muted,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .clip(CircleShape)
                            .veraPress()
                            .clickable(role = Role.Button) {
                                VeraHaptics.tick(view)
                                VeraLook.setStartScreenStyle("lumi_flare")
                            }
                            .padding(horizontal = VeraSpace.sm),
                    ) {
                        Box(
                            Modifier
                                .clip(CircleShape)
                                .background(VeraTokens.ChipSelectedBg)
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                        ) {
                            Text("Use Lumi flare", color = VeraTokens.OnLight, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }

            Spacer(Modifier.height(VeraSpace.md))

            // Category selector tabs (48dp vertical touch target around compact pill)
            LazyRow(
                contentPadding = PaddingValues(horizontal = Gutter),
                horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                modifier = Modifier.fillMaxWidth(),
            ) {
                items(LumiSlot.entries) { slot ->
                    val isSel = activeTab == slot
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .heightIn(min = 48.dp)
                            .clip(CircleShape)
                            .veraPress()
                            .clickable(role = Role.Tab) {
                                VeraHaptics.tick(view)
                                activeTab = slot
                            }
                            .semantics { selected = isSel },
                    ) {
                        Box(
                            Modifier
                                .clip(CircleShape)
                                .background(if (isSel) VeraTokens.ChipSelectedBg else VeraTokens.ChipBg)
                                .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
                        ) {
                            Text(
                                slot.label,
                                color = if (isSel) VeraTokens.OnLight else Dx.Text,
                                fontSize = 13.sp,
                                fontWeight = if (isSel) FontWeight.SemiBold else FontWeight.Medium,
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(VeraSpace.lg))

            val options = activeTab.samples(appearance)
            val sampleWidth = when (activeTab) {
                LumiSlot.Size -> 56.dp
                LumiSlot.Head, LumiSlot.Sides -> 94.dp
                else -> 64.dp
            }
            key(activeTab) {
                LazyRow(
                    contentPadding = PaddingValues(horizontal = Gutter),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    items(options, key = { it.first }) { (label, sample) ->
                        val choice = activeTab.applyTo(appearance, sample)
                        val replaced = when {
                            activeTab == LumiSlot.Head && choice.earsId != appearance.earsId ->
                                LumiCatalog.earsOf(appearance.earsId).label
                            activeTab == LumiSlot.Sides && choice.accessoryId != appearance.accessoryId ->
                                appearance.accessory.label
                            else -> null
                        }
                        val picked = choice == appearance
                        val shape = RoundedCornerShape(VeraRadius.Control)
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier
                                .clip(shape)
                                .background(if (picked) VeraTokens.ChipBg else VeraTokens.ObsidianGround)
                                .border(1.dp, if (picked) VeraTokens.Ivory else VeraTokens.Hairline, shape)
                                .veraPress()
                                .clickable(role = Role.RadioButton) {
                                    VeraHaptics.tick(view)
                                    onChange(choice)
                                }
                                .semantics { selected = picked }
                                .padding(horizontal = 6.dp, vertical = 7.dp),
                        ) {
                            Box(
                                Modifier.size(sampleWidth, 46.dp)
                                    .clip(RoundedCornerShape(8.dp)).lumiSample(sample, activeTab),
                            )
                            Spacer(Modifier.height(4.dp))
                            Text(
                                label, color = if (picked) Dx.Text else Dx.Muted,
                                fontSize = 12.sp, fontWeight = FontWeight.Medium,
                                maxLines = 1,
                            )
                            // Reserve one caption line so the sheet stays still across tabs and selections.
                            Text(
                                replaced?.let { "Replaces $it" }.orEmpty(),
                                color = VeraTokens.TextSecondary, fontSize = 11.sp, maxLines = 1,
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(VeraSpace.md))
        }
    }
}

/** Static crops of the stage artwork. No physics, frame loop or touch listener per option. */
private fun Modifier.lumiSample(sample: LumiAppearance, slot: LumiSlot) = drawWithCache {
    val cx = size.width / 2f
    val width = when (slot) {
        LumiSlot.Eyes -> size.width * 1.34f
        LumiSlot.Smile -> size.width * 2.6f
        LumiSlot.Head, LumiSlot.Sides -> minOf(size.width * 0.63f, size.height * 0.86f)
        LumiSlot.Colour -> size.width * 0.80f
        LumiSlot.Size -> size.width * 0.84f
        else -> size.width * 0.94f
    }
    val baseline = when (slot) {
        LumiSlot.Eyes -> size.height / 2f + 33f * width / 136f
        LumiSlot.Smile -> size.height / 2f + 24f * width / 136f
        else -> size.height - 2.dp.toPx()
    }
    val art = LumiStageArt(sample, width, cx, size.height, density, baseLine = baseline)
    val scratch = Path()
    val eyes = if (art.dotEyes) emptyList() else listOf(-1, 1).map { side ->
        val center = Offset(cx + side * art.eyeOffset, art.eyeY)
        center to Path().apply { addOval(Rect(center, art.eyeRadius)) }
    }
    onDrawBehind {
        val canvas = drawContext.canvas.nativeCanvas
        if (slot == LumiSlot.Flame) {
            val save = canvas.save()
            canvas.translate(cx, size.height / 2f)
            val scale = size.height / 86f
            canvas.scale(scale, scale)
            canvas.rotate(-6f)
            art.drawStarShape(canvas)
            canvas.restoreToCount(save)
        } else {
            art.drawBody(canvas, starPop = 0f, clock = 0f, calm = true)
            art.drawFace(canvas, blink = 0f, happy = false, showEyes = slot != LumiSlot.Smile)
            if (!art.simpleSmile) art.drawSmile(canvas, false)
            val u = width / 320f
            for ((center, clip) in eyes) {
                drawLumiModularEye(
                    sample.eyeId, sample.body, center, art.eyeRadius, clip, null, 0f, 0f, 0f,
                    glisten = false, beamAlpha = 0f, u = u, lidStrokeW = 6.8f * u,
                    scratch = scratch, overheadRim = false,
                )
            }
            if (sample.hasGlasses) art.drawGlasses(canvas)
        }
    }
}
