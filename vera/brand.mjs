// The app's name and generated TV banner, from vera/brand.json, for vera/sync-modules.mjs.
//
// `vera/brand.json` drives GitHub release titles and the TV banner; native app display strings,
// JS/CSS branding, and Android TV banner resources live directly in dxbi.plugin.js, dxbi.theme.css,
// app/, tv/ and ios/. What stays fixed whatever the name (so installed apps keep updating): the icon,
// app ids (com.oldales.vera…), the release file names (Vera-*.apk …), and Windows' data folder.
//
// The banner for the name comes from a folder made by branding/make-brand.py: the build's
// (VERA_BRAND_DIR) or the one kept in the repository (branding/made). They must have been made for
// this name, or the build stops rather than show another name.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Letters, digits, spaces, dots and dashes, up to 20 characters, with at least one letter: safe in
// every place the name goes (JS, CSS, Kotlin, Swift, XML, YAML, file names) and in the banner's font.
const VALID = /^(?=.*[A-Za-z])[A-Za-z0-9][A-Za-z0-9 .-]{0,19}$/;

export function loadBrand(here) {
    const name = JSON.parse(readFileSync(join(here, "brand.json"), "utf8")).name;
    if (typeof name !== "string" || !VALID.test(name) || name !== name.trim() || /\s\s/.test(name)) {
        throw new Error(`vera/brand.json: "name" must be 1-20 letters, digits, single spaces, dots or dashes (got ${JSON.stringify(name)})`);
    }
    // The Windows plugin renames "dx.bi" wherever it appears: a name containing it would be renamed
    // again on every change to the page, for ever
    if (/dx\.bi/i.test(name)) throw new Error(`vera/brand.json: "name" can't contain "dx.bi" (got ${JSON.stringify(name)})`);
    const dir = process.env.VERA_BRAND_DIR || join(here, "branding", "made");
    const madeFor = existsSync(join(dir, "made-for.txt")) ? readFileSync(join(dir, "made-for.txt"), "utf8").trim() : null;
    if (madeFor !== name) {
        throw new Error(`the banner in ${dir} was made for ${JSON.stringify(madeFor)}, not ${JSON.stringify(name)}: run vera/branding/make-brand.py`);
    }
    return { name, upper: name.toUpperCase(), file: (f) => join(dir, f) };
}
