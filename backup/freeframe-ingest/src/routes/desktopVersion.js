'use strict';

/**
 * Version publicada de la aplicacion de escritorio.
 *
 * Es la unica ruta publica del servicio junto al healthcheck, y a proposito:
 * la app necesita saber si hay una version nueva antes de que nadie inicie
 * sesion, y el dato no revela nada (un numero de version y un enlace que el
 * equipo ya conoce). Tampoco toca la base, asi que preguntarla cada pocas
 * horas desde muchas maquinas no afecta a produccion.
 */
async function handle(req, res, ctx) {
  const published = ctx.config.desktopVersion;
  res.json(200, {
    version: published.version,
    url: published.downloadUrl,
    notes: published.notes
  });
}

module.exports = { handle };
