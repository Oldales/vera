const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Build the desktop-targeted dx.bi plugin bundle into app/static/dxbi.plugin.js
fs.mkdirSync(path.join(__dirname, 'static'), { recursive: true });
execFileSync(
    process.execPath,
    [path.join(__dirname, '..', 'vera', 'build-bundles.mjs'), '--target', 'desktop', '--out', path.join(__dirname, 'static')],
    { cwd: path.join(__dirname, '..'), stdio: 'inherit' }
);
if (process.argv.includes('--plugin-only')) process.exit(0);

// Copy .html and .js files from src/components/** to dist/components/**
function copyFiles(srcDir, destDir) {
    if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
    }

    const items = fs.readdirSync(srcDir);

    items.forEach(item => {
        const srcPath = path.join(srcDir, item);
        const destPath = path.join(destDir, item);

        const stat = fs.statSync(srcPath);

        if (stat.isDirectory()) {
            copyFiles(srcPath, destPath);
        } else if (stat.isFile() && !srcPath.endsWith('.ts')) {
            fs.copyFileSync(srcPath, destPath);
            console.log(`Copied: ${srcPath} to ${destPath}`);
        }
    });
}

// Collect component HTML templates for embedding into the sandboxed preload bundle
function collectTemplates(dir, out = {}) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            collectTemplates(full, out);
        } else if (entry.isFile() && entry.name.endsWith('.html')) {
            const key = entry.name.slice(0, -'.html'.length);
            out[key] = fs.readFileSync(full, 'utf8');
        }
    }
    return out;
}

// Copy the 'version' file from the root directory
const versionFileSrc = path.join(__dirname, 'version');
const versionFileDest = path.join(__dirname, 'dist', 'version');

if (fs.existsSync(versionFileSrc)) {
    fs.copyFileSync(versionFileSrc, versionFileDest);
    console.log(`Copied: ${versionFileSrc} to ${versionFileDest}`);
} else {
    console.log('No version file found in the root directory.');
}

const srcDir = path.join(__dirname, 'src', 'components');
const destDir = path.join(__dirname, 'dist', 'components');

copyFiles(srcDir, destDir);

// Bundle preload/index.ts into a single self-contained file for Electron sandbox: true.
// Using platform: 'browser' with only 'electron' external guarantees zero Node built-ins
// (fs, path, os, net, child_process, crypto, etc.) can ever enter the sandboxed preload.
const esbuild = (() => {
    try {
        return require(path.join(__dirname, '..', 'node_modules', 'esbuild'));
    } catch {
        return require('esbuild');
    }
})();

const templates = collectTemplates(srcDir);
// The main process follows download redirects itself. Give it the picker's marker check without
// loading the page, its settings or any of the plugin's other entry points.
esbuild.buildSync({
    stdin: {
        contents: 'export { veraStreamAdultMarked } from "./vera/picker/normalize.js";',
        resolveDir: path.join(__dirname, '..'),
    },
    outfile: path.join(__dirname, 'dist', 'utils', 'StreamSafety.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
});

esbuild.buildSync({
    entryPoints: [path.join(__dirname, 'src', 'preload', 'index.ts')],
    outfile: path.join(__dirname, 'dist', 'preload', 'index.js'),
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    target: 'chrome130',
    external: ['electron'],
    sourcemap: true,
    define: {
        __VERA_TEMPLATES__: JSON.stringify(templates),
        __dirname: '""',
    },
});
console.log(`Bundled sandboxed preload: dist/preload/index.js (${Object.keys(templates).length} embedded templates)`);
