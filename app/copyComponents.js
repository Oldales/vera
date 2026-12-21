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

// Copy the 'version' file from the root directory
const versionFileSrc = path.join(__dirname, 'version');
const versionFileDest = path.join(__dirname, 'dist', 'version');

if (fs.existsSync(versionFileSrc)) {
    fs.copyFileSync(versionFileSrc, versionFileDest);
    console.log(`Copied: ${versionFileSrc} to ${versionFileDest}`);
} else {
    console.log('No version file found in the root directory.');
}

const srcDir = 'src/components';
const destDir = 'dist/components';

copyFiles(srcDir, destDir);