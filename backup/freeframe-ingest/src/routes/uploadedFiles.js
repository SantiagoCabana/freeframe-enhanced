'use strict';

/**
 * GET /hls-ingest/versions/{versionId}/uploaded
 *
 * Lista los archivos que ya estan en el bucket para una version abierta.
 *
 * Existe para que un reintento no vuelva a mandar lo que ya llego. Un HLS de
 * cuatro calidades son miles de segmentos: cuando la subida se corta en el
 * segmento 137 por un error transitorio del almacenamiento, reenviar los 136
 * anteriores desperdicia la transferencia del usuario y multiplica la ventana
 * en la que algo puede volver a fallar.
 *
 * Se devuelve el tamano junto a la ruta a proposito: un objeto presente pero
 * con bytes distintos a los del archivo local quedo a medias (un PUT cortado
 * puede dejar un objeto incompleto), y el cliente debe reenviarlo. Comparar
 * solo por nombre daria por bueno un segmento truncado, que es peor que no
 * tenerlo: el reproductor fallaria recien en manos del espectador.
 *
 * Reutiliza `loadOwnPendingVersion` para no inventar otra regla de acceso: solo
 * el autor de la subida, y solo mientras la version sigue abierta. Una version
 * ya completada no se puede consultar por aca; de lo contrario este endpoint
 * serviria para enumerar el contenido de videos publicados.
 */

const auth = require('../auth');
const paths = require('../paths');
const s3 = require('../s3');
const { loadOwnPendingVersion } = require('./presignBatch');

async function handle(req, res, ctx) {
  const user = await auth.authenticate(req, ctx.config);
  const version = await loadOwnPendingVersion(req.params.versionId, user);

  const prefix = paths.buildPrefix(version.project_id, version.asset_id, version.version_id);
  const objects = await s3.listObjectsUnderPrefix(`${prefix}/`);

  const files = objects.map((object) => ({
    path: object.key.slice(prefix.length + 1),
    size_bytes: object.sizeBytes
  }));

  // Se devuelven tambien el asset y el prefijo: quien reanuda ya no pasa por
  // `initiate`, que era quien se los entregaba, y necesita ambos para registrar
  // la publicacion sin reconstruir el prefijo a mano en el cliente.
  res.json(200, {
    version_id: version.version_id,
    asset_id: version.asset_id,
    s3_prefix: prefix,
    files
  });
}

module.exports = { handle };
