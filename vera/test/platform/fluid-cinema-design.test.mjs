// Fluid Cinema Design System (design/fluid-cinema-feel):
// Verifies Sonnenfeld cinema-obsidian grading, watery-droplet spring grammar, dark cinema glass overlays,
// live billboard drag, HoldMenu symmetric exit, zero raw-hex drift, and VeraCalm compliance.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { androidKtPath, repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot)
    ? resolve((process.env.VERA_ANDROID_BUILD || _veraRepoRoot))
    : null;
const skip = !root || !existsSync(androidKtPath("shared/VeraMotion.kt")) ? "Android phone UI sources not present" : false;
const readUi = (file) => readFileSync(androidKtPath(file), "utf8").replaceAll("\r\n", "\n");

test("Sonnenfeld cinema-obsidian palette and filmic shadow grading live in VeraLook & VeraDetailBlur", { skip }, () => {
    const look = readUi("shared/VeraLook.kt");
    assert.match(look, /val ObsidianGround = Color\(0xFF09090B\)/);
    assert.match(look, /val CinemaGlass = Color\(/);
    assert.match(look, /val StatusOkBadge = Color\(/);
    assert.match(look, /val StatusWarnBadge = Color\(/);
    assert.match(look, /val DestructiveBadge = Color\(/);
    assert.match(look, /fun gradeCinemaShadow\(/);

    const blur = readUi("detail/VeraDetailBlur.kt");
    assert.match(blur, /VeraLook\.gradeCinemaShadow\(/);
    assert.match(blur, /class VeraDetailBackdropElement/);
    assert.match(blur, /VeraMotion\.cinemaGradeSpec/);
    assert.match(blur, /cachedTopBrush/);
    assert.match(blur, /cachedBottomBrush/);
    assert.match(blur, /VeraHeroBottomMaskBrush/);
    assert.doesNotMatch(blur, /Color\(0x/);

    const film = readUi("detail/VeraFilmPage.kt");
    assert.doesNotMatch(film, /Color\(0xFF0A0B0F\)/);
    assert.match(film, /VeraTokens\.ObsidianGround/);

    const bb = readUi("home/VeraBillboard.kt") + "\n" + readUi("home/VeraBillboardState.kt");
    assert.match(bb, /private const val COLOURS_VERSION = 3/);
    assert.match(bb, /VeraLook\.gradeCinemaShadow\(/);
    assert.match(bb, /VeraMotion\.billboardTintSpec/);
    assert.match(readUi("shared/VeraCardSwipe.kt"), /targetState == EnterExitState\.Visible -> VeraMotion\.billboardFade/);
});

test("raw semantic hex literals are purged from StreamPicker, DownloadUi, PartySheet, and VeraShare", { skip }, () => {
    for (const file of ["StreamPicker.kt", "StreamTicket.kt", "DownloadUi.kt", "PartySheet.kt", "settings/VeraShare.kt", "detail/VeraDetailBlur.kt"]) {
        assert.doesNotMatch(readUi(file), /Color\(0x/, `${file} still contains raw Color(0x...) literal`);
    }
    // (a ticket's good and bad inks belong to its paper)
    const ticket = readUi("StreamTicket.kt");
    assert.match(ticket, /if \(instant\) "Instant" to look\.good else if \(pending\) "Not cached" to look\.bad else null/);
    assert.match(ticket, /if \(words\.poor\) paper\.bad else paper\.ink/);
});

test("watery-droplet springs, dark glass overlays, live billboard drag, and HoldMenu exit are wired", { skip }, () => {
    const motion = readUi("shared/VeraMotion.kt");
    assert.match(motion, /val dropletSpring = spring<Float>/);
    assert.match(motion, /val dropletDpSpring = spring<Dp>/);
    assert.match(motion, /val liquidColorSpec: FiniteAnimationSpec<Color>/);
    assert.match(motion, /val cinemaGradeSpec: FiniteAnimationSpec<Color>/);
    assert.match(motion, /val billboardTintSpec: FiniteAnimationSpec<Color>/);
    assert.match(motion, /placementSpec = VeraMotion\.dropletIntOffsetSpring/);

    const veraUi = readUi("shared/VeraUi.kt");
    assert.match(veraUi, /VeraMotion\.dropletDpSpring/);
    assert.match(veraUi, /stretchDp/);
    assert.match(veraUi, /fun VeraHoldMenuCard\([\s\S]*?containerColor: Color = Dx\.Surface/);
    assert.match(veraUi, /drawRoundedFillAndBorder/);
    assert.match(veraUi, /LayoutDirection\.Rtl/);
    assert.match(veraUi, /veraCinemaRimBrush/);
    assert.match(veraUi, /role = Role\.Button/);
    assert.match(veraUi, /minimumInteractiveComponentSize\(\)/);

    // (a notice lies over rows and posters: solid, or the words under it read through; Undo is never in the accent)
    const notice = readUi("shared/VeraSnackbar.kt");
    assert.match(notice, /\.background\(Dx\.Raised, NoticeShape\)/);
    assert.match(notice, /border\(1\.dp, veraCinemaRimBrush, NoticeShape\)/);
    assert.match(notice, /Text\(label, color = VeraTokens\.Ivory/);
    assert.doesNotMatch(notice, /CinemaGlass|Dx\.Accent/);

    const bb = readUi("home/VeraBillboard.kt") + "\n" + readUi("home/VeraBillboardState.kt");
    // (one swipe for Home's billboard and Search's Spotlight: the card carries on the way it was thrown)
    for (const file of ["home/VeraBillboard.kt", "search/VeraSearchHome.kt"]) {
        assert.match(readUi(file), /\.veraCardSwipe\(/, `${file} uses the shared card swipe`);
        assert.match(readUi(file), /\.veraSwipedCard\(/, `${file} moves its cards with it`);
    }
    const swipe = readUi("shared/VeraCardSwipe.kt");
    assert.match(swipe, /animate\(start, start - step \* width \/ 8f, speed, VeraMotion\.softSpring\)/);
    assert.match(swipe, /fun settle\(velocity: Float = 0f\) = run\(VeraMotion\.dropletSpring, velocity\)/);

    const hold = readUi("shared/VeraHoldMenu.kt");
    assert.match(hold, /shown\.animateTo\(1f, VeraMotion\.dropletSpring\)/);
    assert.match(hold, /shown\.animateTo\(0f, tween\(VeraMotion\.Dur\.Exit, easing = VeraMotion\.Accelerate\)\)/);
    assert.match(hold, /if \(!closed\[0\]\) \{/);
    assert.match(hold, /if \(!closed\[0\]\) poster = now/);
    assert.match(hold, /enabled = !exiting/);
    assert.match(hold, /fun scrollBack\(animate: Boolean/);
    assert.match(hold, /startPoster\?\.let \{ poster = it\.translate\(0f, -moved\) \}/);
    assert.match(hold, /alpha = e\.coerceIn\(0f, 1f\)/);
    assert.match(hold, /background\(Dx\.Surface\)/);
    assert.doesNotMatch(hold, /VeraTokens\.CinemaGlass/);
    assert.match(hold, /VeraHaptics\.hold\(view\)/);
});

test("closed VeraCalm bypasses across HomeScreen, VeraSearch, and VeraLibrary", { skip }, () => {
    const home = readUi("HomeScreen.kt");
    assert.match(home, /val calm = VeraCalm\.current\(\)/);
    assert.match(home, /enter = if \(calm\) androidx\.compose\.animation\.EnterTransition\.None/);

    const searchGridUi = readUi("search/SearchGridUi.kt");
    const posterFn = searchGridUi.slice(searchGridUi.indexOf("internal fun SearchPoster("), searchGridUi.indexOf("internal fun SearchPoster(") + 460);
    assert.match(posterFn, /val calm = VeraCalm\.current\(\)/);
    assert.match(posterFn, /if \(calm\) (?:androidx\.compose\.animation\.core\.)?snap\(\)/);

    const lib = readUi("library/VeraLibrary.kt") + "\n" + readUi("library/VeraLibraryComponents.kt");
    assert.match(lib, /if \(calm\) androidx\.compose\.animation\.core\.snap\(\) else VeraMotion\.dropletSpring/);
});
