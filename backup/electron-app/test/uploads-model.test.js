'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

async function main() {
  const source = path.join(__dirname, '..', 'dist', 'renderer', 'features', 'freeframe', 'uploads-model.js');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-uploads-model-'));
  const modulePath = path.join(temporary, 'uploads-model.mjs');
  fs.copyFileSync(source, modulePath);

  try {
    const model = await import(pathToFileURL(modulePath).href);

    assert.deepStrictEqual(model.normalizeViewPreferences({ mode: 'bad', filter: 'bad', sort: 'bad' }), {
      mode: 'grid', filter: 'all', sort: 'modified', sidebarCollapsed: false
    });
    assert.deepStrictEqual(model.normalizeCustomization({
      favorites: [{ type: 'asset', id: 'a1', name: 'Video' }, { type: 'folder', id: 'f1', name: 'Clases', projectId: 'p1' }, { type: 'bad', id: 'x', name: 'X' }],
      folderColors: { a1: '#123456' }
    }), {
      favorites: [{ type: 'folder', id: 'f1', name: 'Clases', projectId: 'p1' }],
      folderColors: { a1: '#123456' }
    });
    assert.deepStrictEqual(model.normalizeCustomization({
      favorites: [{ type: 'folder', id: 'orphan', name: 'Sin proyecto' }], folderColors: {}
    }).favorites, [], 'una carpeta sin proyecto no deja un favorito inutilizable');

    const entries = [
      { id: 'a', name: 'Zulu', updated_at: '2026-01-02T00:00:00Z' },
      { id: 'b', name: 'Alfa', updated_at: '2026-01-01T00:00:00Z' }
    ];
    const preferences = { ...model.DEFAULT_VIEW, sort: 'name' };
    assert.deepStrictEqual(
      model.sortLibraryEntries(entries, 'folder', preferences, (_type, id) => id === 'a').map((item) => item.id),
      ['a', 'b'],
      'las carpetas favoritas permanecen antes del orden alfabetico'
    );

    const active = model.pickActiveShare([
      { token: 'disabled', is_enabled: false },
      { token: 'expired', expires_at: '2020-01-01T00:00:00Z' },
      { token: 'active', visibility: 'secure', has_password: true, permission: 'comment' }
    ]);
    assert.strictEqual(active.token, 'active');
    assert.deepStrictEqual(model.shareTags(active).map((tag) => tag.text), [
      'Solo usuarios de FreeFrame', 'Con contraseña', 'Permite comentar'
    ]);

    console.log('uploads-model: PASS');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
