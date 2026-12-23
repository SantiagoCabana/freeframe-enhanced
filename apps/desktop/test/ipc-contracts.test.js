'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
// Los dos mapas de canales viven juntos en contracts/channels.ts, con
// EventChannelMap al final, porque de ahi en adelante se cuentan los eventos.
const contracts = fs.readFileSync(path.join(root, 'src/shared/contracts/channels.ts'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'src/preload/preload.ts'), 'utf8');
const mainDir = path.join(root, 'src/main');

const invokeContracts = new Set(
  [...contracts.matchAll(/^\s*'([^']+)':\s*\{\s*args:/gm)].map((match) => match[1])
);
const eventBlock = contracts.slice(contracts.indexOf('export interface EventChannelMap'));
const eventContracts = new Set(
  [...eventBlock.matchAll(/^\s*'([^']+)':/gm)].map((match) => match[1])
);
const preloadInvokes = new Set(
  [...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((match) => match[1])
);
const preloadEvents = new Set(
  [...preload.matchAll(/ipcRenderer\.on\('([^']+)'/g)].map((match) => match[1])
);

// Los handlers viven junto a su feature (`features/<feature>/<feature>.ipc.ts`),
// mas los transversales en `app/`. Se recorre `src/main` completo para que
// agregar una feature no obligue a tocar este test.
function collectIpcSources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) return collectIpcSources(target);
    if (!entry.name.endsWith('.ipc.ts')) return [];
    return [fs.readFileSync(target, 'utf8')];
  });
}

const ipcSources = collectIpcSources(mainDir).join('\n');
const mainHandlers = new Set(
  [...ipcSources.matchAll(/ipcMain\.handle\('([^']+)'/g)].map((match) => match[1])
);

for (const channel of preloadInvokes) {
  assert(invokeContracts.has(channel), `falta contrato de invocación para ${channel}`);
}
for (const channel of mainHandlers) {
  assert(invokeContracts.has(channel), `falta contrato del handler principal ${channel}`);
}
for (const channel of invokeContracts) {
  assert(preloadInvokes.has(channel), `el contrato ${channel} no está expuesto por el preload`);
  assert(mainHandlers.has(channel), `el contrato ${channel} no tiene handler principal`);
}
for (const channel of preloadEvents) {
  assert(eventContracts.has(channel), `falta contrato de evento para ${channel}`);
}
for (const channel of eventContracts) {
  assert(preloadEvents.has(channel), `el evento ${channel} no está expuesto por el preload`);
}

assert.strictEqual(invokeContracts.size, 88, 'el mapa conserva los 88 canales IPC actuales');
for (const channel of ['ff:publishVersion', 'ff:recentVideos']) {
  assert(invokeContracts.has(channel), `existe el canal ${channel}`);
}
for (const channel of ['ff:scanOrphans', 'ff:purgeOrphans']) {
  assert(!invokeContracts.has(channel), `«Liberar espacio» se retiró: no existe ${channel}`);
}
assert.strictEqual(eventContracts.size, 12, 'el mapa conserva los 12 eventos actuales');

console.log('ipc-contracts: PASS');
