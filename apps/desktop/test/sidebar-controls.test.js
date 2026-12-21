'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readCssGraph } = require('./helpers/css-source');

const compiledFile = path.join(__dirname, '../dist/renderer/features/freeframe/sidebar-controls.js');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-sidebar-'));
const tempFile = path.join(tempDir, 'sidebar-controls.mjs');
fs.copyFileSync(compiledFile, tempFile);

(async () => {
  const {
    resolveSidebarControls,
    initialSidebarVisibility,
    persistsSidebarState,
    SIDEBAR_LABELS,
    SIDEBAR_OVERLAY_QUERY
  } = await import(`file://${tempFile}`);

  assert.deepStrictEqual(
    resolveSidebarControls({ available: true, visible: true }),
    { sidebar: true, toggleButton: true, expanded: true },
    'el único control permanece disponible para contraer la barra'
  );
  assert.deepStrictEqual(
    resolveSidebarControls({ available: true, visible: false }),
    { sidebar: false, toggleButton: true, expanded: false },
    'el mismo control permanece disponible para abrir la barra'
  );
  assert.deepStrictEqual(
    resolveSidebarControls({ available: false, visible: true }),
    { sidebar: false, toggleButton: false, expanded: false },
    'donde la barra no aplica tampoco aparece el control'
  );

  assert.strictEqual(initialSidebarVisibility({ overlay: false, collapsed: false }), true);
  assert.strictEqual(initialSidebarVisibility({ overlay: false, collapsed: true }), false);
  assert.strictEqual(initialSidebarVisibility({ overlay: true, collapsed: false }), false);
  assert.strictEqual(persistsSidebarState({ overlay: false }), true);
  assert.strictEqual(persistsSidebarState({ overlay: true }), false);
  assert.notStrictEqual(SIDEBAR_LABELS.open, SIDEBAR_LABELS.close);
  assert.strictEqual(SIDEBAR_OVERLAY_QUERY, '(max-width: 900px)');

  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  const css = readCssGraph(path.join(__dirname, '../src/renderer/app/app.css')).css;
  const toggleTags = html.match(/<button[^>]*id="remote-sidebar-toggle"[^>]*>/g) || [];
  assert.strictEqual(toggleTags.length, 1, 'solo existe un control de barra lateral');
  assert(!html.includes('id="remote-sidebar-close"'), 'no queda un segundo control dentro de la barra');
  assert(html.indexOf('id="remote-sidebar-toggle"') < html.indexOf('</header>'),
    'el control único vive junto a la marca');
  assert(toggleTags[0].includes('aria-controls="remote-sidebar"'));
  assert(/\.app-brand-zone:hover\s+\.library-sidebar-toggle/.test(css),
    'el control para contraer aparece al recorrer la zona de marca');
  assert(css.includes('.library-sidebar-toggle:focus-visible') && !css.includes('.app-brand-zone:focus-within'),
    'el foco de un clic no deja visible permanentemente el control expandido');
  assert(css.includes('.library-sidebar-toggle:not(.is-expanded)'),
    'el control para reabrir permanece visible');
  assert(!css.includes('.library-sidebar-toggle.is-expanded.is-click-hidden'),
    'el control no queda bloqueado hasta que el puntero salga de la marca');

  fs.rmSync(tempDir, { recursive: true, force: true });
  console.log('sidebar-controls: PASS');
})().catch((error) => {
  fs.rmSync(tempDir, { recursive: true, force: true });
  throw error;
});
