const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

function signed(pathname, date, expires, signature) {
  return `https://storage.example.test${pathname}?X-Amz-Date=${date}&X-Amz-Expires=${expires}&X-Amz-Signature=${signature}`;
}

async function main() {
  const source = path.join(__dirname, '..', 'dist', 'renderer', 'features', 'freeframe', 'library', 'covers.js');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-covers-'));
  const target = path.join(temporary, 'covers.mjs');
  fs.copyFileSync(source, target);
  try {
    const covers = await import(pathToFileURL(target).href);
    const start = Date.UTC(2026, 11, 30, 12, 0, 0);
    const first = signed('/p/a/v/thumbnail.jpg', '20261230T120000Z', 3600, 'aaa');
    const second = signed('/p/a/v/thumbnail.jpg', '20261230T121000Z', 3600, 'bbb');

    assert.strictEqual(covers.signatureExpiry(first), start + 3600 * 1000);
    assert.strictEqual(covers.stableCover('asset-1', first, start), first);
    // La misma imagen firmada de nuevo reutiliza la URL ya cargada.
    assert.strictEqual(covers.stableCover('asset-1', second, start + 10 * 60 * 1000), first);
    // Cerca del vencimiento se usa la firma nueva.
    assert.strictEqual(covers.stableCover('asset-1', second, start + 56 * 60 * 1000), second);

    // Otra imagen del mismo video no se confunde con la anterior.
    const custom = signed('/p/a/v/thumbnails/x.jpg', '20261230T120000Z', 3600, 'ccc');
    assert.strictEqual(covers.stableCover('asset-1', custom, start), custom);

    // Tras cambiar la miniatura se olvida lo recordado.
    const fresh = signed('/p/a/v/thumbnail.jpg', '20261230T121500Z', 3600, 'ddd');
    covers.forgetCovers('asset-1');
    assert.strictEqual(covers.stableCover('asset-1', fresh, start + 15 * 60 * 1000), fresh);

    assert.strictEqual(covers.stableCover('asset-2', null, start), null);
    assert.strictEqual(covers.coverIdentity(first), 'https://storage.example.test/p/a/v/thumbnail.jpg');
    assert.strictEqual(covers.coverIdentity(second), covers.coverIdentity(first));
    console.log('covers: PASS');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
