'use strict';

/**
 * Pruebas del emparejamiento local <-> FreeFrame.
 *
 * El foco esta en lo que puede hacer daño: vincular dos videos que no son el
 * mismo. Por eso la mayoria de los casos son negativos.
 *
 * `reconcile` se prueba con repositorios y API falsos: lo que se verifica es
 * la orquestacion (que no escriba con la red rota, que respete los `done`),
 * no better-sqlite3.
 */

const assert = require('assert');

const reconciler = require('../dist/main/features/freeframe/reconciler');

const {
  normalizeText,
  normalizeFilename,
  localFingerprint,
  remoteFingerprint,
  compare,
  matchAll,
  flattenFolderIds,
  isRepairCandidate,
  collectRemoteAssets,
  reconcile
} = reconciler;

let checks = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  checks += 1;
}
function eq(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message);
  checks += 1;
}

// --- Normalizacion ----------------------------------------------------------

eq(normalizeText('Mi Vídeo Ñandú (final)'), 'mi video nandu final',
  'quita acentos, ñ y puntuación');
eq(normalizeFilename('C:\\Users\\ana\\Mi Video.mp4'), 'mi video',
  'parte rutas de Windows aunque el proceso corra en Linux');
eq(normalizeFilename('/home/ana/Mi Video.MP4'), 'mi video',
  'parte rutas POSIX y descarta la extensión');
eq(normalizeText('  ---  '), '', 'un texto sin letras ni dígitos queda vacío');

// --- Huellas ----------------------------------------------------------------

const local = localFingerprint({
  id: 1,
  title: 'Clase de Física',
  slug: 'clase-de-fisica',
  sourcePath: '/videos/clase_de_fisica.mp4',
  durationSec: 620.4,
  width: 1920,
  height: 1080
});

ok(local.titles.has('clase de fisica'), 'el título entra normalizado');
ok(local.filenames.has('clase de fisica'), 'el archivo fuente entra normalizado');

const remote = remoteFingerprint({
  id: 'asset-1',
  name: 'Clase de Física',
  project_id: 'proj-1',
  latest_version: {
    files: [{
      original_filename: '/videos/clase_de_fisica.mp4',
      duration_seconds: 620.9,
      width: 1920,
      height: 1080
    }]
  }
});

eq(remote.projectId, 'proj-1', 'toma el proyecto del propio asset');
eq(remote.durationSec, 620.9, 'lee la duración del media_file');

// --- Regla 1: identidad -----------------------------------------------------

ok(compare(local, remote).matched, 'mismo título, archivo y duración: enlaza');

const otroNombre = remoteFingerprint({
  id: 'asset-x',
  name: 'Clase de Química',
  latest_version: { files: [{ duration_seconds: 620.4, width: 1920, height: 1080 }] }
});
ok(!compare(local, otroNombre).matched,
  'mismos datos técnicos pero otro nombre: NO enlaza');
eq(compare(local, otroNombre).reasons, [],
  'sin coincidencia de texto ni se evalúa lo técnico');

// --- Regla 2: el texto solo no alcanza --------------------------------------

const sinTecnicos = remoteFingerprint({ id: 'asset-2', name: 'Clase de Física' });
const veredictoSinTecnicos = compare(local, sinTecnicos);
ok(!veredictoSinTecnicos.matched,
  'título idéntico pero sin ningún dato técnico: NO enlaza');
eq(veredictoSinTecnicos.veto, 'sin datos tecnicos que confirmen',
  'y deja explicado por qué');

const localSinTecnicos = localFingerprint({
  id: 9, title: 'Clase de Física', slug: 'clase-de-fisica', sourcePath: null
});
ok(!compare(localSinTecnicos, remote).matched,
  'si el que no tiene datos técnicos es el local, tampoco enlaza');

// --- Regla 3: veto ----------------------------------------------------------

const duracionDistinta = remoteFingerprint({
  id: 'asset-3',
  name: 'Clase de Física',
  latest_version: {
    files: [{
      original_filename: 'clase_de_fisica.mp4',
      duration_seconds: 900,
      width: 1920,
      height: 1080
    }]
  }
});
const veredictoDuracion = compare(local, duracionDistinta);
ok(!veredictoDuracion.matched,
  'título y archivo idénticos pero otra duración: NO enlaza');
eq(veredictoDuracion.veto, 'duracion distinta', 'el veto queda registrado');

// Tolerancia: el historial reconstruido desde disco suma #EXTINF y redondea.
const duracionCercana = remoteFingerprint({
  id: 'asset-4',
  name: 'Clase de Física',
  latest_version: { files: [{ duration_seconds: 621.6, width: 1920, height: 1080 }] }
});
ok(compare(local, duracionCercana).matched,
  'una diferencia dentro de la tolerancia sí enlaza');

const largoLocal = localFingerprint({
  id: 10, title: 'Documental', slug: 'documental',
  sourcePath: 'documental.mp4', durationSec: 7200, width: 1920, height: 1080
});
const largoRemoto = remoteFingerprint({
  id: 'asset-largo', name: 'Documental',
  latest_version: { files: [{ duration_seconds: 7240, width: 1920, height: 1080 }] }
});
ok(compare(largoLocal, largoRemoto).matched,
  'en videos largos la tolerancia escala con la duración');

const largoDemasiado = remoteFingerprint({
  id: 'asset-largo-2', name: 'Documental',
  latest_version: { files: [{ duration_seconds: 7500, width: 1920, height: 1080 }] }
});
ok(!compare(largoLocal, largoDemasiado).matched,
  'pero no tanto como para tragarse cinco minutos de diferencia');

// La resolución solo veta cuando no hay duración con la que comparar.
const soloResolucion = localFingerprint({
  id: 11, title: 'Spot', slug: 'spot', sourcePath: 'spot.mp4',
  durationSec: null, width: 1920, height: 1080
});
const resolucionDistinta = remoteFingerprint({
  id: 'asset-5', name: 'Spot', latest_version: { files: [{ width: 1280, height: 720 }] }
});
ok(!compare(soloResolucion, resolucionDistinta).matched,
  'sin duración, una resolución distinta veta');

const resolucionIgual = remoteFingerprint({
  id: 'asset-6', name: 'Spot', latest_version: { files: [{ width: 1920, height: 1080 }] }
});
ok(compare(soloResolucion, resolucionIgual).matched,
  'sin duración, la resolución sirve como confirmación');

// --- Renombrados y coincidencias cruzadas -----------------------------------

const renombrado = remoteFingerprint({
  id: 'asset-7',
  name: 'Versión final revisada',
  latest_version: {
    files: [{
      original_filename: 'clase_de_fisica.mp4',
      duration_seconds: 620.4,
      width: 1920,
      height: 1080
    }]
  }
});
ok(compare(local, renombrado).matched,
  'un asset renombrado en la web se reconoce por su nombre de archivo original');

// --- Regla 4: unicidad ------------------------------------------------------

const gemeloA = remoteFingerprint({
  id: 'gemelo-a', name: 'Clase de Física', project_id: 'p1',
  latest_version: { files: [{ duration_seconds: 620.4, width: 1920, height: 1080 }] }
});
const gemeloB = remoteFingerprint({
  id: 'gemelo-b', name: 'Clase de Física', project_id: 'p2',
  latest_version: { files: [{ duration_seconds: 620.4, width: 1920, height: 1080 }] }
});

const dosRemotos = matchAll([local], [gemeloA, gemeloB]);
eq(dosRemotos.links, [], 'dos assets igual de válidos: no se enlaza ninguno');
eq(dosRemotos.ambiguous.length, 1, 'y queda anotado como ambiguo');
eq(dosRemotos.ambiguous[0].candidates.sort(), ['gemelo-a', 'gemelo-b'],
  'con los dos candidatos a la vista');

const copiaLocal = localFingerprint({
  id: 2,
  title: 'Clase de Física',
  slug: 'clase-de-fisica-2',
  sourcePath: '/videos/clase_de_fisica.mp4',
  durationSec: 620.4,
  width: 1920,
  height: 1080
});
const dosLocales = matchAll([local, copiaLocal], [gemeloA]);
eq(dosLocales.links, [],
  'dos conversiones del mismo archivo compitiendo por un asset: ninguna gana');
eq(dosLocales.ambiguous.length, 2, 'las dos quedan marcadas como ambiguas');

const unico = matchAll([local], [gemeloA]);
eq(unico.links.length, 1, 'una coincidencia única sí enlaza');
eq(unico.links[0].videoId, 1);
eq(unico.links[0].assetId, 'gemelo-a');
eq(unico.links[0].projectId, 'p1');

const sinCandidatos = matchAll([local], [otroNombre]);
eq(sinCandidatos.unmatched.length, 1, 'lo que no coincide queda como no enlazado');

// --- Selección de candidatos ------------------------------------------------

ok(isRepairCandidate({ status: 'done', uploadStatus: 'not_uploaded' }),
  'una conversión lista y sin subir es candidata');
ok(isRepairCandidate({ status: 'done', uploadStatus: 'error' }),
  'una subida con error también: pudo fallar solo el registro final');
ok(!isRepairCandidate({ status: 'done', uploadStatus: 'done', uploadAssetId: 'a' }),
  'lo ya publicado no se toca');
ok(!isRepairCandidate({ status: 'done', uploadStatus: 'uploading' }),
  'una subida en curso no se toca: la maneja el uploader');
ok(!isRepairCandidate({ status: 'done', uploadStatus: 'queued' }),
  'una subida en cola tampoco');
ok(!isRepairCandidate({ status: 'error', uploadStatus: 'not_uploaded' }),
  'una conversión fallida no tiene nada que enlazar');
ok(!isRepairCandidate({ status: 'done', uploadStatus: 'error', uploadAssetId: 'a' }),
  'si ya hay asset conocido no hace falta adivinarlo');

// --- Lectura remota ---------------------------------------------------------

eq(flattenFolderIds([{ id: 'a', children: [{ id: 'b', children: [{ id: 'c' }] }] }]),
  ['a', 'b', 'c'], 'aplana el árbol de carpetas completo');

(async () => {
  // Un fallo de red deja la vista incompleta y lo dice.
  const apiRoto = {
    listProjects: async () => [{ id: 'p1' }],
    folderTree: async () => { throw new Error('fetch failed'); },
    listAssets: async () => []
  };
  const roto = await collectRemoteAssets(apiRoto);
  eq(roto.complete, false, 'un error de red marca la lectura como incompleta');
  eq(roto.reason, 'fetch failed', 'y conserva el motivo');

  // Los no-video y los borrados se descartan.
  const apiMixto = {
    listProjects: async () => [{ id: 'p1' }],
    folderTree: async () => [],
    listAssets: async () => [
      { id: 'v1', name: 'video', asset_type: 'video' },
      { id: 'i1', name: 'imagen', asset_type: 'image' },
      { id: 'v2', name: 'borrado', asset_type: 'video', deleted_at: '2024-01-01' }
    ]
  };
  const mixto = await collectRemoteAssets(apiMixto);
  eq(mixto.complete, true);
  eq(mixto.assets.map((entry) => entry.asset.id), ['v1'],
    'solo entran videos vivos');

  // --- Orquestación de reconcile -------------------------------------------

  function fakeRepos(videos) {
    const writes = [];
    return {
      writes,
      videosRepo: { listVideos: () => videos },
      uploadsRepo: {
        linkExistingRemote: (videoId, payload) => {
          const video = videos.find((item) => item.id === videoId);
          // Refleja la garantía real del repositorio: un `done` no se pisa.
          if (video && video.uploadStatus === 'done') return 'preserved';
          writes.push({ videoId, ...payload });
          return 'linked';
        }
      }
    };
  }

  const videoSinSubir = {
    id: 1,
    title: 'Clase de Física',
    slug: 'clase-de-fisica',
    sourcePath: '/videos/clase_de_fisica.mp4',
    status: 'done',
    uploadStatus: 'not_uploaded',
    durationSec: 620.4,
    width: 1920,
    height: 1080
  };

  const apiOk = {
    listProjects: async () => [{ id: 'p1' }],
    folderTree: async () => [],
    listAssets: async () => [{
      id: 'asset-1',
      name: 'Clase de Física',
      asset_type: 'video',
      project_id: 'p1',
      latest_version: {
        files: [{
          original_filename: 'clase_de_fisica.mp4',
          duration_seconds: 620.4,
          width: 1920,
          height: 1080
        }]
      }
    }],
    getAsset: async () => null
  };

  const repos = fakeRepos([videoSinSubir]);
  const resultado = await reconcile({
    api: apiOk,
    webUrl: 'https://freeframe.example',
    ...repos
  });

  eq(resultado.linked, 1, 'enlaza el video que ya estaba publicado');
  eq(repos.writes.length, 1, 'y lo persiste una sola vez');
  eq(repos.writes[0].assetId, 'asset-1');
  eq(repos.writes[0].remoteUrl,
    'https://freeframe.example/projects/p1/assets/asset-1',
    'arma la URL con proyecto y asset, que es la que la web resuelve');

  // Un fallo de red no debe escribir NADA.
  const reposRed = fakeRepos([videoSinSubir]);
  const caido = await reconcile({
    api: {
      listProjects: async () => { throw new Error('ENOTFOUND'); },
      folderTree: async () => [],
      listAssets: async () => []
    },
    webUrl: 'https://freeframe.example',
    ...reposRed
  });
  eq(caido.complete, false, 'sin servidor la reconciliación no se completa');
  eq(caido.linked, 0, 'y no enlaza nada');
  eq(reposRed.writes, [], 'ni escribe en la base: el estado previo se conserva');

  // Un asset ya reservado por otra conversión no se ofrece de nuevo.
  const yaPublicado = {
    id: 2,
    title: 'Clase de Física',
    slug: 'clase-de-fisica-vieja',
    sourcePath: '/videos/clase_de_fisica.mp4',
    status: 'done',
    uploadStatus: 'done',
    uploadAssetId: 'asset-1',
    durationSec: 620.4,
    width: 1920,
    height: 1080
  };
  const reposReservado = fakeRepos([videoSinSubir, yaPublicado]);
  const reservado = await reconcile({
    api: apiOk,
    webUrl: 'https://freeframe.example',
    ...reposReservado
  });
  eq(reservado.linked, 0,
    'el único asset ya pertenece a otra conversión: no se reasigna');
  eq(reposReservado.writes, [], 'y no se escribe nada');
  eq(reservado.remote, 0, 'el asset reservado ni siquiera entra como candidato');

  // Sin candidatos no se habla con el servidor siquiera.
  let tocado = false;
  const reposVacio = fakeRepos([yaPublicado]);
  const vacio = await reconcile({
    api: {
      listProjects: async () => { tocado = true; return []; },
      folderTree: async () => [],
      listAssets: async () => []
    },
    webUrl: 'https://freeframe.example',
    ...reposVacio
  });
  eq(vacio.linked, 0);
  eq(tocado, false,
    'si no hay nada que reparar no se hace ni una petición de red');

  console.log(`reconciler: PASS (${checks} comprobaciones)`);
})().catch((error) => {
  console.error('reconciler: FAIL');
  console.error(error);
  process.exit(1);
});
