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

    const layout = {
      mode: 'grid', size: 'medium', showInfo: true, titleLines: 1, filter: 'all', sort: 'modified', direction: 'desc'
    };
    assert.deepStrictEqual(model.normalizeViewPreferences({ mode: 'bad', filter: 'bad', sort: 'bad' }), {
      root: layout, project: layout, sidebarCollapsed: false
    });
    // Las preferencias de versiones anteriores pasan a la raiz y a los proyectos;
    // el filtro solo existe dentro de los proyectos y 'recent' ahora es Fecha.
    const legacy = model.normalizeViewPreferences({ mode: 'list', filter: 'videos', sort: 'name', sidebarCollapsed: true });
    assert.deepStrictEqual(legacy.root, { ...layout, mode: 'list', sort: 'name', direction: 'asc' });
    assert.deepStrictEqual(legacy.project, { ...layout, mode: 'list', filter: 'videos', sort: 'name', direction: 'asc' });
    assert.strictEqual(legacy.sidebarCollapsed, true);
    assert.strictEqual(model.normalizeViewPreferences({ sort: 'recent' }).project.sort, 'modified');
    const stored = model.normalizeViewPreferences({
      root: { size: 'large', showInfo: false },
      project: { titleLines: 3, size: 'huge', direction: 'asc' }
    });
    assert.deepStrictEqual(stored.root, { ...layout, size: 'large', showInfo: false });
    assert.deepStrictEqual(stored.project, { ...layout, titleLines: 3, direction: 'asc' });
    assert.notStrictEqual(model.normalizeViewPreferences(null).root, model.DEFAULT_VIEW.root,
      'cada lectura devuelve su propia copia');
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
    const preferences = { sort: 'name', direction: 'asc' };
    assert.deepStrictEqual(
      model.sortLibraryEntries(entries, 'folder', preferences, (_type, id) => id === 'a').map((item) => item.id),
      ['a', 'b'],
      'las carpetas favoritas permanecen antes del orden alfabetico'
    );
    const none = () => false;
    assert.deepStrictEqual(model.sortLibraryEntries(entries, 'folder', { sort: 'name', direction: 'asc' }, none).map((item) => item.id), ['b', 'a']);
    assert.deepStrictEqual(model.sortLibraryEntries(entries, 'folder', { sort: 'name', direction: 'desc' }, none).map((item) => item.id), ['a', 'b']);
    assert.deepStrictEqual(model.sortLibraryEntries(entries, 'folder', { sort: 'modified', direction: 'desc' }, none).map((item) => item.id), ['a', 'b'],
      'mas reciente primero');
    assert.deepStrictEqual(model.sortLibraryEntries(entries, 'folder', { sort: 'modified', direction: 'asc' }, none).map((item) => item.id), ['b', 'a'],
      'mas antiguo primero');
    assert.strictEqual(model.defaultDirection('name'), 'asc');
    assert.strictEqual(model.defaultDirection('modified'), 'desc');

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
