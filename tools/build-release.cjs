'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const RELEASE_DIR = path.join(ROOT, 'release');
const BACKUP_DIR = path.join(ROOT, 'backup');
const RELEASE_HTML = path.join(RELEASE_DIR, 'RESQ_3D.html');
const BACKUP_HTML = path.join(BACKUP_DIR, 'RESQ_3D_BACKUP.html');

const SCRIPTS_IN_ORDER = [
  'src/world.js',
  'src/planner.js',
  'src/mission.js',
  'vendor/three.min.js',
  'src/view.js',
  'src/main.js'
];

function stripDebugStateHook(mainSrc) {
  const hookRe = /\r?\n  \/\/ Read-only diagnostic snapshot for automated verification[\s\S]*?\r?\n  \}\);\r?\n/;
  if (!hookRe.test(mainSrc)) {
    throw new Error('Could not locate RESQ_DEBUG_STATE block in src/main.js');
  }
  const stripped = mainSrc.replace(hookRe, '\n');
  if (stripped.includes('RESQ_DEBUG_STATE')) {
    throw new Error('RESQ_DEBUG_STATE remained after stripping.');
  }
  return stripped;
}

function stripComments(code) {
  return code.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\/|\/\/.*$/gm, (m, str) => (str ? str : ''));
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildRelease() {
  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');

  // Inline stylesheet.
  const cssTag = '<link rel="stylesheet" href="styles.css">';
  if (!html.includes(cssTag)) {
    throw new Error('Stylesheet link tag not found in index.html');
  }
  if (/<\/style/i.test(css)) {
    throw new Error('styles.css contains </style sequence.');
  }
  html = html.replace(cssTag, () => `<style>\n${css}\n  </style>`);

  // Inline classic scripts in exact execution order, stripping RESQ_DEBUG_STATE from release main.js.
  const inlinedParts = [];
  for (const rel of SCRIPTS_IN_ORDER) {
    let src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (rel === 'src/main.js') {
      src = stripDebugStateHook(src);
    }
    if (/<\/script/i.test(src)) {
      throw new Error(`${rel} contains </script sequence.`);
    }
    const tag = `<script src="${rel}"></script>`;
    if (!html.includes(tag)) {
      throw new Error(`Script tag missing in index.html: ${tag}`);
    }
    html = html.replace(tag, '');
    inlinedParts.push(`  <script>\n${src}\n  </script>`);
  }

  const bodyClose = '</body>';
  const closeIdx = html.lastIndexOf(bodyClose);
  if (closeIdx === -1) {
    throw new Error('</body> not found in index.html');
  }
  html = html.slice(0, closeIdx) + inlinedParts.join('\n') + '\n' + html.slice(closeIdx);

  html=html.replace('</body>',()=> '<!-- Three.js license\n'+fs.readFileSync(path.join(ROOT,'vendor/LICENSE'),'utf8')+'-->\n</body>');
  const app=require('./vendor.cjs').applicationCode(html);
  const checks = [
    ['no-external-link-css', !/<link[^>]+rel=["']stylesheet["']/i.test(html)],
    ['no-external-script-src', !/<script[^>]+src=/i.test(html)],
    ['no-debug-hook', !html.includes('RESQ_DEBUG_STATE')],
    ['no-remote-url', !/(https?|wss?):\/\//i.test(app)],
    ['no-module-script', !/type\s*=\s*["']module["']/i.test(html)],
    ['no-network-or-storage', !/\b(fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|sendBeacon|EventSource|Math\.random)\b/.test(stripComments(app))],
    ['no-dynamic-exec', !/\beval\s*\(|\bnew\s+Function\b|\bset(?:Timeout|Interval)\s*\(\s*['"]/.test(stripComments(app))]
  ];
  const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
  if (failed.length > 0) {
    throw new Error(`Release static checks failed: ${failed.join(', ')}`);
  }

  const buf = Buffer.from(html, 'utf8');
  fs.writeFileSync(RELEASE_HTML, buf);
  fs.writeFileSync(BACKUP_HTML, buf);

  const hash = sha256(buf);
  console.log(`BUILT: ${RELEASE_HTML} (${buf.length} bytes, sha256=${hash})`);
  console.log(`BACKUP: ${BACKUP_HTML} (${buf.length} bytes, sha256=${sha256(fs.readFileSync(BACKUP_HTML))})`);
}

buildRelease();

const pagesDir = path.join(ROOT, 'docs');
fs.mkdirSync(pagesDir, { recursive: true });
fs.copyFileSync(RELEASE_HTML, path.join(pagesDir, 'index.html'));
