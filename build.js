const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const isProd = process.env.NODE_ENV === 'production';
const outDir = path.join(__dirname, 'dist');

// Validate local settings before replacing the currently built extension.
function loadDashboardUrl() {
  const configPath = path.join(__dirname, 'attendance.local.json');
  const { dashboardUrl } = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (typeof dashboardUrl !== 'string' || dashboardUrl.includes('?') || dashboardUrl.includes('#')) {
    throw new Error('Invalid dashboard URL');
  }
  const url = new URL(dashboardUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/i.test(url.hostname) ||
      url.hostname === 'example.com' || url.hostname.endsWith('.example.com')) {
    throw new Error('Invalid dashboard URL');
  }
  return url;
}

let dashboardUrl;
try {
  dashboardUrl = loadDashboardUrl();
} catch {
  console.error('Set dashboardUrl in attendance.local.json to your real HTTPS attendance dashboard URL without credentials, a custom port, query, or fragment. See attendance.example.json.');
  process.exit(1);
}

const attendancePattern = `${dashboardUrl.origin}/*`;
const manifestTemplate = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'));
manifestTemplate.host_permissions.unshift(attendancePattern);
for (const script of manifestTemplate.content_scripts) {
  script.matches.push(attendancePattern);
}

// Clean dist directory
if (fs.existsSync(outDir)) {
  fs.rmSync(outDir, { recursive: true, force: true });
}
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifestTemplate, null, 2) + '\n');

// Copy static files
const staticFiles = [
  'src/icon.png',
  'src/popup/popup.html',
  'src/popup/popup.css',
  'src/options/options.html',
  'src/options/options.css'
];

staticFiles.forEach(file => {
  if (fs.existsSync(file)) {
    const dest = path.join(outDir, path.basename(file));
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
  define: { __ATTENDANCE_DASHBOARD_URL__: JSON.stringify(dashboardUrl.href.replace(/\/+$/, '')) },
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
