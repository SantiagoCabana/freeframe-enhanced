'use strict';

/**
 * Configuracion leida del entorno.
 *
 * Se valida al arrancar y no despues: un servicio que arranca sin credenciales
 * y falla en la primera peticion real es mucho mas dificil de diagnosticar que
 * uno que se niega a levantar con un mensaje claro.
 *
 * Los nombres de las variables son los mismos que usa FreeFrame para que se
 * puedan copiar tal cual desde el compose existente.
 */

/** Variables sin las que el servicio no puede funcionar. */
const REQUIRED = [
  'DATABASE_URL',
  'JWT_SECRET',
  'S3_BUCKET',
  'S3_ENDPOINT',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY'
];

function readInt(name, fallback, env = process.env) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} debe ser un entero positivo (recibido: ${raw})`);
  }
  return value;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

/** Tres numeros separados por punto, igual que la version del instalador. */
const VERSION_RE = /^\d+\.\d+\.\d+$/;

/** Solo el Drive del equipo: el aviso no debe poder apuntar a cualquier sitio. */
const DOWNLOAD_URL_RE = /^https:\/\/(drive|docs)\.google\.com\//i;

const MAX_RELEASE_NOTES = 280;

/**
 * Version publicada de la aplicacion de escritorio (opcional).
 *
 * Existe para que el equipo se entere de una version nueva sin que nadie
 * avise: la app compara su propia version con esta y muestra el aviso. Cambiar
 * una variable y redesplegar es mas barato que recompilar la aplicacion.
 *
 * Sin version configurada la ruta no se registra, asi que una app que pregunte
 * recibe un 404 y no muestra nada. Es el mismo criterio del relay de alertas.
 */
function loadDesktopVersion(env) {
  const version = String(env.DESKTOP_LATEST_VERSION || '').trim();
  const downloadUrl = String(env.DESKTOP_DOWNLOAD_URL || '').trim();
  const notes = String(env.DESKTOP_RELEASE_NOTES || '').trim();

  if (!version) return null;

  if (!VERSION_RE.test(version)) {
    throw new Error(`DESKTOP_LATEST_VERSION debe tener el formato 1.0.6 (recibido: ${version})`);
  }
  if (!downloadUrl) {
    throw new Error('DESKTOP_DOWNLOAD_URL es obligatoria cuando se publica DESKTOP_LATEST_VERSION');
  }
  // El aviso termina en un `shell.openExternal` en la maquina del usuario. Si
  // alguien lograra escribir en el entorno, esta lista blanca evita convertir
  // el boton en un enlace a un sitio arbitrario para toda la organizacion.
  if (!DOWNLOAD_URL_RE.test(downloadUrl)) {
    throw new Error('DESKTOP_DOWNLOAD_URL debe ser una URL https de drive.google.com o docs.google.com');
  }

  return {
    version,
    downloadUrl,
    // Las notas se pintan como texto en la interfaz. Se limpian los saltos de
    // linea y se recortan para que una variable larga no deforme la ventana.
    notes: notes ? notes.replace(/\s+/g, ' ').slice(0, MAX_RELEASE_NOTES) : null
  };
}

/**
 * Relay de alertas criticas (opcional).
 *
 * Toda la configuracion es de servidor a proposito: la URL del webhook de
 * Google Chat es en si misma una credencial (cualquiera que la tenga puede
 * publicar en la sala), asi que no puede viajar dentro del instalador de
 * escritorio ni quedar en el repositorio. La app solo conoce la direccion de
 * este endpoint y un token propio, revocable sin tocar Google.
 *
 * Si no hay token configurado la funcion queda apagada y la ruta ni siquiera
 * se registra: un 404 no le confirma a nadie que la feature existe.
 */
function loadAlerts(env) {
  const token = String(env.CRITICAL_ALERT_TOKEN || '').trim();
  const tokenSha256 = String(env.CRITICAL_ALERT_TOKEN_SHA256 || '').trim();
  const webhookUrl = String(env.GOOGLE_CHAT_WEBHOOK_URL || '').trim();

  if (!token && !tokenSha256) return null;

  if (token && tokenSha256) {
    throw new Error(
      'Configura CRITICAL_ALERT_TOKEN o CRITICAL_ALERT_TOKEN_SHA256, no ambos'
    );
  }
  // Un token corto se adivina por fuerza bruta aunque la comparacion sea
  // constante en tiempo. 32 caracteres es el minimo razonable para un secreto
  // generado al azar (`openssl rand -hex 32` da 64).
  if (token && token.length < 32) {
    throw new Error('CRITICAL_ALERT_TOKEN debe tener al menos 32 caracteres');
  }
  if (tokenSha256 && !SHA256_HEX_RE.test(tokenSha256)) {
    throw new Error('CRITICAL_ALERT_TOKEN_SHA256 debe ser un SHA-256 en hexadecimal (64 caracteres)');
  }
  // Solo HTTPS y solo el dominio de Google Chat: si alguien logra escribir en
  // el entorno, esto evita que el relay se convierta en un proxy de salida
  // hacia un host arbitrario (SSRF con credenciales del servidor).
  if (webhookUrl && !/^https:\/\/chat\.googleapis\.com\//i.test(webhookUrl)) {
    throw new Error('GOOGLE_CHAT_WEBHOOK_URL debe ser una URL https de chat.googleapis.com');
  }

  return {
    token: token || null,
    tokenSha256: tokenSha256 ? tokenSha256.toLowerCase() : null,
    webhookUrl: webhookUrl || null,
    // Google Chat responde en decenas de ms. Cinco segundos ya es generoso y
    // evita que un webhook colgado retenga sockets del sidecar.
    timeoutMs: readInt('CRITICAL_ALERT_TIMEOUT_MS', 5000, env),
    rateLimit: {
      windowMs: readInt('CRITICAL_ALERT_RATE_WINDOW_SECONDS', 600, env) * 1000,
      // Un incidente real son pocos mensajes. El tope protege la cuota de
      // Google y evita que un token filtrado inunde la sala del equipo.
      max: readInt('CRITICAL_ALERT_RATE_MAX', 10, env)
    }
  };
}

function load(env = process.env) {
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length) {
    throw new Error(
      `Faltan variables de entorno obligatorias: ${missing.join(', ')}`
    );
  }

  return {
    port: readInt('PORT', 8100, env),
    databaseUrl: env.DATABASE_URL,

    jwtSecret: env.JWT_SECRET,
    jwtAlgorithm: env.JWT_ALGORITHM || 'HS256',

    s3: {
      bucket: env.S3_BUCKET,
      endpoint: env.S3_ENDPOINT,
      // R2 ignora la region pero el SDK exige una; FreeFrame usa "auto".
      region: env.S3_REGION || 'auto',
      accessKeyId: env.S3_ACCESS_KEY,
      secretAccessKey: env.S3_SECRET_KEY
    },

    // 0 = sin limite, igual que MAX_UPLOAD_BYTES en FreeFrame.
    maxUploadBytes: Number.parseInt(env.MAX_UPLOAD_BYTES || '0', 10) || 0,

    // Cuantos segundos se cachea el usuario tras validar su token. Un lote de
    // 400 archivos hace una sola consulta en vez de 400.
    userCacheSeconds: readInt('USER_CACHE_SECONDS', 60, env),

    // Debe coincidir con la retencion de borrado suave de FreeFrame. Las filas
    // que el sidecar marco para purga ya superaron este plazo y no deben volver
    // a aparecer como restaurables mientras espera el recolector.
    softDeleteRetentionDays: readInt('SOFT_DELETE_RETENTION_DAYS', 30, env),

    // Permite desactivar la verificacion de esquema en un entorno donde la
    // base todavia no migro. No deberia usarse en produccion.
    skipSchemaCheck: env.SKIP_SCHEMA_CHECK === 'true',

    // null = relay de alertas apagado.
    alerts: loadAlerts(env),

    // null = no se anuncia ninguna version de escritorio.
    desktopVersion: loadDesktopVersion(env)
  };
}

module.exports = { load, loadAlerts, loadDesktopVersion, REQUIRED };
