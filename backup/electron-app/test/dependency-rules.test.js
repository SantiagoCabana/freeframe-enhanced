'use strict';

/**
 * Comprueba que la estructura por features se mantenga sana.
 *
 * El codigo esta organizado en tres zonas por proceso (main y renderer):
 *
 *   app ──► features ──► core
 *
 * y las reglas que lo sostienen son estas:
 *
 *   1. `core` es la base compartida: no puede depender de ninguna feature ni
 *      de `app`, porque entonces dejaria de ser reutilizable.
 *   2. Un `*.ipc.ts` solo valida la entrada y llama a su service. Si un IPC
 *      importara otro IPC, los canales dejarian de ser independientes.
 *   3. Una feature usa otra unicamente a traves de su `*.service`, nunca
 *      alcanzando sus archivos internos.
 *   4. Una feature no importa de `app`: el arranque conoce a las features,
 *      no al contrario.
 *
 * Este test lee los fuentes, no el compilado, y falla indicando el archivo y
 * el import exactos, para que una violacion se corrija en el momento de
 * introducirla y no meses despues.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const srcDir = path.join(root, 'src');

function collectSources(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectSources(full, out);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

// Quita comentarios y cadenas para no confundir un ejemplo escrito en un
// comentario con una dependencia real.
function dependencies(code) {
  const specs = [];
  for (const match of code.matchAll(/^\s*(?:import\s[^'"]*from\s*|import\s*)['"]([^'"]+)['"]/gm)) specs.push(match[1]);
  for (const match of code.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.push(match[1]);
  return specs.filter((spec) => spec.startsWith('.'));
}

// El proceso main usa require sin extension; el renderer, imports con .js que
// en realidad apuntan al .ts de al lado.
function resolveSpec(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base.replace(/\.js$/, '.ts'),
    `${base}.ts`,
    path.join(base, 'index.ts'),
    base
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function classify(file) {
  const rel = path.relative(srcDir, file).split(path.sep).join('/');
  const zoned = rel.match(/^(main|renderer)\/(app|core|features)\//);
  if (zoned) {
    const feature = rel.match(/^(?:main|renderer)\/features\/([^/]+)\//);
    return { rel, proc: zoned[1], zone: zoned[2], feature: feature ? feature[1] : null };
  }
  return { rel, proc: rel.split('/')[0], zone: 'otra', feature: null };
}

const files = collectSources(srcDir);
const violations = [];

for (const file of files) {
  const from = classify(file);
  const code = fs.readFileSync(file, 'utf8');

  for (const spec of dependencies(code)) {
    const target = resolveSpec(file, spec);
    assert(target, `import que no resuelve: ${from.rel} -> ${spec}`);

    const to = classify(target);
    if (to.proc !== from.proc) continue;

    if (from.zone === 'core' && (to.zone === 'features' || to.zone === 'app')) {
      violations.push(`core no puede depender de ${to.zone}: ${from.rel} -> ${spec}`);
    }

    if (/\.ipc\.ts$/.test(from.rel) && /\.ipc\.ts$/.test(to.rel)) {
      violations.push(`un IPC no puede importar otro IPC: ${from.rel} -> ${spec}`);
    }

    if (from.zone === 'features' && to.zone === 'features'
      && from.feature && to.feature && from.feature !== to.feature
      && !/\.service\.ts$/.test(to.rel)) {
      violations.push(`la feature ${from.feature} debe usar ${to.feature} por su service: ${from.rel} -> ${spec}`);
    }

    if (from.zone === 'features' && to.zone === 'app') {
      violations.push(`una feature no puede depender de app: ${from.rel} -> ${spec}`);
    }
  }
}

assert.deepStrictEqual(violations, [], `\n${violations.join('\n')}\n`);
assert(files.length > 100, 'se esperaban mas fuentes: revisa el recorrido de src');

console.log(`dependency-rules: PASS (${files.length} fuentes)`);
