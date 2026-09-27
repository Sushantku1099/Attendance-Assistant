const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const isProd = process.env.NODE_ENV === 'production';
const outDir = path.join(__dirname, 'dist');

// Clean dist directory
if (fs.existsSync(outDir)) {
  fs.rmSync(outDir, { recursive: true, force: true });
}
fs.mkdirSync(outDir, { recursive: true });

// Copy static files
const staticFiles = [
  'manifest.json',
  'src/icon.png',
  'src/popup/popup.html',
  'src/popup/popup.css',
  'src/options/options.html',
  'src/options/options.css'
];

staticFiles.forEach(file => {
  if (fs.existsSync(file)) {
    const dest = file === 'manifest.json' 
      ? path.join(outDir, 'manifest.json')
      : path.join(outDir, path.basename(file));
    fs.copyFileSync(file, dest);
  } else {
    console.error(`[ERROR] Static file missing: ${file}`);
    process.exit(1);
  }
});

// Build TypeScript
esbuild.build({
  entryPoints: {
    'service-worker': 'src/background/service-worker.ts',
    'content-script': 'src/content/content-script.ts',
    'popup': 'src/popup/popup.ts',
    'options': 'src/options/options.ts'
  },
  bundle: true,
  minify: isProd,
  sourcemap: !isProd,
  target: ['es2022'],
  outdir: outDir,
}).then(() => {
  // Post-build validation
  const manifestPath = path.join(outDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  const requiredFiles = [];

  if (manifest.background && manifest.background.service_worker) {
    requiredFiles.push(manifest.background.service_worker);
  }
  if (manifest.content_scripts) {
    manifest.content_scripts.forEach(script => {
      if (script.js) requiredFiles.push(...script.js);
      if (script.css) requiredFiles.push(...script.css);
    });
  }
  if (manifest.action && manifest.action.default_popup) {
    requiredFiles.push(manifest.action.default_popup);
  }

  let hasError = false;
  requiredFiles.forEach(file => {
    if (!fs.existsSync(path.join(outDir, file))) {
      console.error(`[VALIDATION ERROR] Manifest references missing file: ${file}`);
      hasError = true;
    }
  });

  // Verify popup.html references popup.js
  const popupHtmlPath = path.join(outDir, 'popup.html');
  if (fs.existsSync(popupHtmlPath)) {
    const htmlContent = fs.readFileSync(popupHtmlPath, 'utf8');
    if (!htmlContent.includes('popup.js')) {
      console.error(`[VALIDATION ERROR] popup.html does not reference popup.js`);
      hasError = true;
    }
  }

  if (hasError) {
    console.error('Build failed validation.');
    process.exit(1);
  }

  console.log('Build complete and validated!');
}).catch(() => process.exit(1));
