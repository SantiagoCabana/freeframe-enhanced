const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

async function main() {
  const rendererDir = path.join(__dirname, '..', 'dist', 'renderer');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-folder-style-'));
  // El dialogo vive en su feature y sus utilidades en core: se aplanan en el
  // directorio temporal y se reescriben los especificadores a esa copia plana.
  const sources = {
    'folder-style-dialog.js': path.join(rendererDir, 'features', 'freeframe', 'folder-style-dialog.js'),
    'dom.js': path.join(rendererDir, 'core', 'dom.js'),
    'icons.js': path.join(rendererDir, 'core', 'icons.js')
  };
  for (const [file, source] of Object.entries(sources)) {
    fs.copyFileSync(source, path.join(temporary, file.replace('.js', '.mjs')));
  }
  let source = fs.readFileSync(path.join(temporary, 'folder-style-dialog.mjs'), 'utf8');
  source = source.replace("'../../core/dom.js'", "'./dom.mjs'").replace("'../../core/icons.js'", "'./icons.mjs'");
  fs.writeFileSync(path.join(temporary, 'folder-style-dialog.mjs'), source);

  try {
    const { folderColorTokens, normalizeFolderColor } = await import(pathToFileURL(path.join(temporary, 'folder-style-dialog.mjs')).href);
    assert.strictEqual(normalizeFolderColor('#12abef'), '#12ABEF');
    assert.strictEqual(folderColorTokens('#12ABEF')['--folder-surface'], '#12ABEF',
      'la superficie conserva exactamente el color seleccionado');
    assert.strictEqual(folderColorTokens('#FFF4A3')['--folder-ink'], '#172126',
      'los colores claros reciben texto oscuro legible');
    assert.strictEqual(folderColorTokens('#14213D')['--folder-ink'], '#FFFFFF',
      'los colores oscuros reciben texto claro legible');
    console.log('folder-style: PASS');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
