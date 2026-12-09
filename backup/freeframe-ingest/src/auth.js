'use strict';

/**
 * Verificacion de tokens de FreeFrame.
 *
 * El sidecar no emite tokens: solo valida los que emitio FreeFrame, usando el
 * mismo JWT_SECRET. Replica exactamente lo que hace middleware/auth.py:
 *
 *   1. firma valida con el algoritmo configurado
 *   2. claim `type` igual a "access" (un refresh token no sirve para operar)
 *   3. el usuario existe y no esta desactivado
 *   4. el claim `ver` coincide con users.token_version
 *
 * El paso 4 es lo que hace que cambiar la contrasena invalide las sesiones
 * viejas: FreeFrame incrementa token_version y los tokens previos dejan de
 * valer. Si el sidecar lo omitiera, seria una puerta trasera a sesiones que el
 * usuario cree cerradas.
 */

const jwt = require('jsonwebtoken');
const db = require('./db');

/** Error con status HTTP para que el router lo traduzca sin interpretar texto. */
class AuthError extends Error {
  constructor(message, status = 401) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
  }
}

// Cache de usuarios validados. Una subida firma miles de archivos en lotes; sin
// esto cada lote golpearia la base solo para releer la misma fila.
const userCache = new Map();

function cacheGet(userId, ttlSeconds) {
  const entry = userCache.get(userId);
  if (!entry) return null;
  if (Date.now() - entry.at > ttlSeconds * 1000) {
    userCache.delete(userId);
    return null;
  }
  return entry.user;
}

function cacheSet(userId, user) {
  userCache.set(userId, { user, at: Date.now() });
}

function clearCache() {
  userCache.clear();
}

/** Extrae el token del header Authorization, o null. */
function extractBearer(headerValue) {
  if (typeof headerValue !== 'string') return null;
  const match = headerValue.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * Decodifica y valida la firma. Traduce los errores de la libreria a mensajes
 * que sirvan al usuario final.
 */
function decodeToken(token, config) {
  try {
    return jwt.verify(token, config.jwtSecret, { algorithms: [config.jwtAlgorithm] });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw new AuthError('Token expired');
    }
    throw new AuthError('Invalid token');
  }
}

/**
 * Devuelve el usuario detras del token, o lanza AuthError.
 *
 * `deps` permite inyectar la capa de datos en los tests sin levantar Postgres.
 */
async function authenticate(req, config, deps = db) {
  const token = extractBearer(req.headers.authorization);
  if (!token) {
    throw new AuthError('Not authenticated');
  }

  const payload = decodeToken(token, config);

  // Un refresh token tiene firma valida pero no autoriza a operar. Sin este
  // chequeo, un token de 7 dias serviria como si fuera uno de 15 minutos.
  if (payload.type !== 'access') {
    throw new AuthError('Invalid token type');
  }
  if (!payload.sub) {
    throw new AuthError('Invalid token');
  }

  const cached = cacheGet(payload.sub, config.userCacheSeconds);
  const user = cached || (await deps.findActiveUser(payload.sub));
  if (!user) {
    throw new AuthError('User not found');
  }
  if (!cached) cacheSet(payload.sub, user);

  // `ver` puede faltar en tokens viejos; FreeFrame asume 1 en ese caso.
  const tokenVersion = payload.ver === undefined ? 1 : payload.ver;
  if (Number(tokenVersion) !== Number(user.token_version)) {
    // El usuario cambio su contrasena: se invalida tambien la copia cacheada
    // para que el proximo intento no vuelva a leer datos viejos.
    userCache.delete(payload.sub);
    throw new AuthError('Session expired, please log in again');
  }

  return user;
}

/**
 * Exige un rol minimo sobre el proyecto.
 *
 * Misma jerarquia y mismos mensajes que services/permissions.py, para que un
 * usuario que ya conoce FreeFrame reciba el error que espera.
 */
async function requireProjectRole(projectId, user, minimumRole, deps = db) {
  const role = await deps.findMemberRole(projectId, user.id);
  if (!role) {
    throw new AuthError('Not a project member', 403);
  }
  const rank = deps.ROLE_RANK[role] || 0;
  const required = deps.ROLE_RANK[minimumRole] || 0;
  if (rank < required) {
    throw new AuthError(`Requires ${minimumRole} role`, 403);
  }
  return role;
}

module.exports = {
  AuthError,
  extractBearer,
  decodeToken,
  authenticate,
  requireProjectRole,
  clearCache
};
