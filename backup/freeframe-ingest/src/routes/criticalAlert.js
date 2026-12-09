'use strict';

/**
 * POST /alerts/critical
 *
 * Relay de alertas criticas de la aplicacion de escritorio hacia Google Chat.
 *
 * Por que existe: el webhook de Google Chat es una credencial sin permisos
 * (quien lo tenga publica en la sala, sin autenticacion adicional y sin forma
 * de auditar quien fue). Meterlo en el instalador de escritorio equivale a
 * publicarlo: un .asar se descomprime con `npx asar extract`. Este endpoint lo
 * mantiene del lado del servidor; la app solo conoce un token propio, que se
 * revoca cambiando una variable de entorno sin tocar la configuracion de Google.
 *
 * A diferencia del resto del sidecar, aca NO se usa el JWT de FreeFrame: la
 * alerta se dispara justamente cuando FreeFrame no responde, y validar el token
 * exigiria consultar la base del servicio que se esta reportando como caido.
 * Se usa un token compartido dedicado, comparado en tiempo constante.
 */

const crypto = require('crypto');

const { ValidationError } = require('./shared');

/** Los tipos de incidente que la app puede reportar. Lista cerrada. */
const KINDS = new Set(['API de FreeFrame', 'Subidas a FreeFrame', 'Prueba manual']);

const STATES = new Set(['incidente', 'recuperado', 'prueba']);

/**
 * Tope de cuerpo propio, muy por debajo del global de 2 MB. Una alerta legitima
 * ronda los 300 bytes: cualquier cosa mas grande es abuso o un bug del cliente.
 */
const MAX_ALERT_BYTES = 4 * 1024;

const MAX_DETAIL = 500;

/** Ventana maxima que la app puede declarar (minutos). */
const MAX_WINDOW_MINUTES = 60;

/** El umbral del monitor de escritorio. Menos que esto no es un incidente. */
const MIN_FAILURE_COUNT = 5;

class AlertError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'AlertError';
    this.status = status;
  }
}

/**
 * Comparacion en tiempo constante.
 *
 * `timingSafeEqual` exige buffers del mismo largo y lanza si no lo son, con lo
 * que la propia excepcion filtraria el largo del secreto. Se comparan hashes
 * SHA-256 en su lugar: siempre 32 bytes, sea cual sea el token.
 */
function constantTimeEquals(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/** Compara el token presentado contra un SHA-256 configurado, sin revelar largos. */
function constantTimeEqualsHash(presented, expectedHex) {
  const actual = crypto.createHash('sha256').update(String(presented), 'utf8').digest();
  let expected;
  try {
    expected = Buffer.from(expectedHex, 'hex');
  } catch {
    return false;
  }
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function extractBearer(headerValue) {
  if (typeof headerValue !== 'string') return null;
  const match = headerValue.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * Autoriza la peticion.
 *
 * El mensaje de error es el mismo para "sin header" y "token equivocado": un
 * atacante no debe poder distinguir si acerto el formato. Y nunca se registra
 * ni se devuelve el token recibido, ni siquiera truncado.
 */
function authorize(req, alerts) {
  const presented = extractBearer(req.headers.authorization);
  if (!presented) {
    throw new AlertError('Unauthorized', 401);
  }
  const ok = alerts.tokenSha256
    ? constantTimeEqualsHash(presented, alerts.tokenSha256)
    : constantTimeEquals(presented, alerts.token);
  if (!ok) {
    throw new AlertError('Unauthorized', 401);
  }
}

/**
 * Limitador por ventana deslizante, en memoria.
 *
 * Es global y no por IP: detras del proxy de Dokploy todas las peticiones
 * llegan con la misma IP de origen, asi que particionar por ella daria una
 * falsa sensacion de aislamiento. El unico consumidor legitimo es la app de
 * escritorio, y un incidente real produce un puñado de mensajes.
 */
function createRateLimiter({ windowMs, max }) {
  const hits = [];
  return {
    check(now = Date.now()) {
      while (hits.length && now - hits[0] > windowMs) hits.shift();
      if (hits.length >= max) {
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000)) };
      }
      hits.push(now);
      return { allowed: true };
    },
    reset() {
      hits.length = 0;
    }
  };
}

function requireEnum(value, field, allowed) {
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new ValidationError(`${field} is not allowed`);
  }
  return value;
}

/**
 * Valida el cuerpo contra un esquema cerrado.
 *
 * Cerrado en serio: una clave desconocida es un rechazo, no un campo ignorado.
 * Lo que salga de aca se convierte en un mensaje visible para todo el equipo,
 * asi que la superficie tiene que ser exactamente la que se disenio.
 */
function parseBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError('Request body must be a JSON object');
  }

  const allowed = new Set(['kind', 'state', 'count', 'windowMinutes', 'detail', 'occurredAt', 'test']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) throw new ValidationError(`Unexpected field: ${key}`);
  }

  const kind = requireEnum(raw.kind, 'kind', KINDS);
  const state = requireEnum(raw.state, 'state', STATES);
  const isTest = raw.test === true;

  if (isTest !== (state === 'prueba')) {
    throw new ValidationError('test must be true only for state "prueba"');
  }
  if (isTest !== (kind === 'Prueba manual')) {
    throw new ValidationError('kind "Prueba manual" requires state "prueba"');
  }

  // Solo un incidente lleva conteo, y nunca por debajo del umbral del monitor:
  // el servidor no confia en que el cliente respete su propia regla.
  let count = null;
  let windowMinutes = null;
  if (state === 'incidente') {
    const rawCount = raw.count;
    if (!Number.isInteger(rawCount) || rawCount < MIN_FAILURE_COUNT || rawCount > 1000) {
      throw new ValidationError(`count must be an integer between ${MIN_FAILURE_COUNT} and 1000`);
    }
    count = rawCount;

    const rawWindow = raw.windowMinutes;
    if (!Number.isInteger(rawWindow) || rawWindow < 1 || rawWindow > MAX_WINDOW_MINUTES) {
      throw new ValidationError(`windowMinutes must be an integer between 1 and ${MAX_WINDOW_MINUTES}`);
    }
    windowMinutes = rawWindow;
  } else if (raw.count !== undefined || raw.windowMinutes !== undefined) {
    throw new ValidationError('count and windowMinutes only apply to state "incidente"');
  }

  let detail = '';
  if (raw.detail !== undefined && raw.detail !== null) {
    if (typeof raw.detail !== 'string') throw new ValidationError('detail must be a string');
    if (raw.detail.length > MAX_DETAIL) {
      throw new ValidationError(`detail exceeds ${MAX_DETAIL} characters`);
    }
    detail = raw.detail;
  }

  if (typeof raw.occurredAt !== 'string' || raw.occurredAt.length > 40) {
    throw new ValidationError('occurredAt must be an ISO-8601 string');
  }
  const occurredAtMs = Date.parse(raw.occurredAt);
  if (!Number.isFinite(occurredAtMs)) {
    throw new ValidationError('occurredAt must be an ISO-8601 string');
  }

  return { kind, state, count, windowMinutes, detail, occurredAt: new Date(occurredAtMs).toISOString(), test: isTest };
}

/**
 * Neutraliza el texto libre antes de que llegue al mensaje.
 *
 * Se quitan saltos de linea (evitan que un detalle inyecte lineas falsas en la
 * sala) y el marcado de Google Chat, y se recortan credenciales que el mensaje
 * de error del cliente pudiera arrastrar: una URL firmada de S3 lleva la firma
 * en la query, y una sala de Chat es un lugar donde queda archivada.
 */
function sanitizeText(value) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/([?&](?:key|token|signature|x-amz-signature|x-amz-credential|access_token)=)[^&\s]+/gi, '$1[OCULTO]')
    .replace(/(bearer\s+)[a-z0-9._~+/-]+=*/gi, '$1[OCULTO]')
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s]+/gi, '$1?[PARAMETROS OCULTOS]')
    .replace(/[*_`~<>]/g, '')
    .trim()
    .slice(0, MAX_DETAIL);
}

function cardText(value) {
  return sanitizeText(value).replace(/&/g, '&amp;');
}

function decoratedText(topLabel, text, bottomLabel, icon) {
  return {
    decoratedText: {
      topLabel,
      text: cardText(text),
      ...(bottomLabel ? { bottomLabel: cardText(bottomLabel) } : {}),
      ...(icon ? { startIcon: { knownIcon: icon } } : {}),
      wrapText: true
    }
  };
}

function buildMessage(alert) {
  const when = alert.occurredAt;
  const detail = sanitizeText(alert.detail);
  let cardId;
  let title;
  let subtitle;
  let status;
  let statusDetail;

  if (alert.state === 'prueba') {
    cardId = 'freeframe-alert-test';
    title = '🧪 PRUEBA DE ALERTAS';
    subtitle = 'FreeFrame-desktop · Integración operativa';
    status = 'Conexión confirmada';
    statusDetail = 'No corresponde a ningún incidente real.';
  } else if (alert.state === 'recuperado') {
    cardId = 'freeframe-alert-recovered';
    title = '✅ SERVICIO RECUPERADO';
    subtitle = sanitizeText(alert.kind);
    status = 'Funcionamiento restablecido';
    statusDetail = 'El servicio volvió a responder correctamente.';
  } else {
    cardId = 'freeframe-alert-critical';
    title = '🚨 INCIDENTE CRÍTICO';
    subtitle = sanitizeText(alert.kind);
    status = `${alert.count} fallas consecutivas`;
    statusDetail = `Detectadas dentro de una ventana de ${alert.windowMinutes} minutos.`;
  }

  const widgets = [
    decoratedText('ESTADO', status, statusDetail, alert.state === 'recuperado' ? 'STAR' : 'DESCRIPTION'),
    { divider: {} },
    decoratedText('FECHA Y HORA', when, 'Registro generado automáticamente', 'CLOCK')
  ];
  if (detail) {
    widgets.push({ divider: {} });
    widgets.push(decoratedText('DETALLE TÉCNICO', detail, '', 'DESCRIPTION'));
  }

  return {
    cardsV2: [{
      cardId,
      card: {
        header: { title, subtitle },
        sections: [{ widgets }]
      }
    }]
  };
}

/**
 * Publica en Google Chat.
 *
 * `deps.fetch` permite inyectar el transporte en los tests sin salir a la red.
 */
async function deliver(alert, alerts, deps = {}) {
  const doFetch = deps.fetch || globalThis.fetch;
  const response = await doFetch(alerts.webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify(buildMessage(alert)),
    // Sin timeout un webhook colgado deja la peticion del cliente esperando
    // hasta que el proxy la corte, reteniendo un socket del sidecar.
    signal: AbortSignal.timeout(alerts.timeoutMs)
  });
  if (!response.ok) {
    throw new AlertError('Alert delivery failed', 502);
  }
}

function createHandler(alerts, deps = {}) {
  const limiter = deps.limiter || createRateLimiter(alerts.rateLimit);

  async function handle(req, res) {
    authorize(req, alerts);

    // El tope global son 2 MB; para esta ruta es desproporcionado. Se corta por
    // Content-Length y tambien por tamano real, porque el header es del cliente
    // y puede mentir.
    const declared = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(declared) && declared > MAX_ALERT_BYTES) {
      throw new AlertError('Payload too large', 413);
    }
    if (Buffer.byteLength(JSON.stringify(req.body ?? null), 'utf8') > MAX_ALERT_BYTES) {
      throw new AlertError('Payload too large', 413);
    }

    const alert = parseBody(req.body);

    // El limite se aplica despues de autenticar y validar: un cuerpo malformado
    // no debe poder consumir la cuota de un incidente real.
    const verdict = limiter.check();
    if (!verdict.allowed) {
      const error = new AlertError('Too many requests', 429);
      error.retryAfterSeconds = verdict.retryAfterSeconds;
      throw error;
    }

    // Token valido pero webhook sin configurar: se responde 200 con
    // `delivered:false` para que la app pueda decir "no configurado" en vez de
    // mostrar un fallo. No es un error del cliente.
    if (!alerts.webhookUrl) {
      res.json(200, { delivered: false, reason: 'not_configured' });
      return;
    }

    try {
      await deliver(alert, alerts, deps);
    } catch (error) {
      // El detalle del fallo (URL del webhook, respuesta de Google) se queda
      // aca; el cliente solo necesita saber que no se entrego.
      console.error(`[ingest] relay de alerta fallo: ${error.name === 'AlertError' ? error.message : 'error de transporte'}`);
      throw new AlertError('Alert delivery failed', 502);
    }

    // Sin eco del contenido: la respuesta no repite lo enviado.
    res.json(200, { delivered: true });
  }

  return { handle, limiter };
}

module.exports = {
  createHandler,
  createRateLimiter,
  parseBody,
  buildMessage,
  sanitizeText,
  constantTimeEquals,
  constantTimeEqualsHash,
  extractBearer,
  AlertError,
  KINDS,
  STATES,
  MAX_ALERT_BYTES,
  MIN_FAILURE_COUNT
};
