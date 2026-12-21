'use strict';

/**
 * Monitor de incidentes criticos.
 *
 * Un error suelto no es un incidente: la conexion del usuario se cae, un
 * request expira, el servidor reinicia. Avisar por cada uno entrena al equipo a
 * ignorar las alertas. Solo se considera incidente una racha de al menos
 * MIN_FAILURES fallas dentro de WINDOW_MS, y despues de avisar se calla durante
 * COOLDOWN_MS para no repetir el mismo mensaje mientras el problema sigue.
 *
 * El envio va contra el sidecar (`/alerts/critical`), no contra Google Chat.
 * La URL del webhook es una credencial y no puede viajar dentro del instalador:
 * el .asar se descomprime con un comando. Aca solo hay un token propio,
 * revocable del lado del servidor.
 */

const activityLog = require('./activity-log');

const WINDOW_MS = 10 * 60 * 1000;
const MIN_FAILURES = 5;
const COOLDOWN_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10000;

interface RelayConfig { url: string; token: string }
interface RelayPayload {
  kind: string;
  state: 'incidente' | 'recuperado' | 'prueba';
  count?: number;
  windowMinutes?: number;
  test?: boolean;
  detail: string;
  occurredAt: string;
}
interface AlertDependencies {
  config?: RelayConfig | null;
  fetch?: typeof globalThis.fetch;
}
type AlertResult =
  | { ok: true; reason: 'delivered' }
  | { ok: false; reason: 'not_configured' }
  | { ok: false; reason: 'failed'; status?: number; detail?: string };

const failures = new Map<string, number[]>();
const alertedAt = new Map<string, number>();

/**
 * Configuracion del relay, leida del entorno.
 *
 * Se exige HTTPS: en texto plano el token viajaria visible en cada alerta.
 * Sin ambas variables la funcion queda apagada y la app sigue funcionando
 * normalmente; el registro local nunca depende del relay.
 */
function relayConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig | null {
  const url = String(env.CRITICAL_ALERT_RELAY_URL || '').trim();
  const token = String(env.CRITICAL_ALERT_RELAY_TOKEN || '').trim();
  if (/^https:\/\//i.test(url) && token) return { url, token };
  try { return require('./alert-config').load() as RelayConfig | null; } catch { return null; }
}

/**
 * Entrega una alerta ya construida.
 *
 * Devuelve un resultado en vez de lanzar: quien llama nunca debe romperse
 * porque el relay no este disponible. `deps.fetch` permite inyectar el
 * transporte en los tests.
 */
async function postAlert(payload: RelayPayload, deps: AlertDependencies = {}): Promise<AlertResult> {
  const config = deps.config || relayConfig();
  if (!config) return { ok: false, reason: 'not_configured' };

  const doFetch = deps.fetch || globalThis.fetch;
  try {
    const response = await doFetch(config.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.token}`
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    if (response.status === 200) {
      let body: { delivered?: boolean } | null = null;
      try {
        body = await response.json() as { delivered?: boolean };
      } catch {
        body = null;
      }
      // El servidor acepto la alerta pero no tiene webhook cargado. Es un
      // estado de configuracion, no un fallo de entrega.
      if (body && body.delivered === false) {
        return { ok: false, reason: 'not_configured' };
      }
      return { ok: true, reason: 'delivered' };
    }

    // El status es informacion util para diagnosticar y no revela secretos.
    return { ok: false, reason: 'failed', status: response.status };
  } catch (error) {
    // `error.message` puede traer la URL, pero nunca el token: no se
    // interpola en ningun mensaje.
    return { ok: false, reason: 'failed', detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Envia y registra el fallo si lo hubo. Nunca lanza. */
async function sendAlert(payload: RelayPayload, deps: AlertDependencies = {}): Promise<AlertResult> {
  const result = await postAlert(payload, deps);
  if (!result.ok && result.reason === 'failed') {
    activityLog.error(
      'Alertas',
      'No se pudo entregar una alerta critica al intermediario.',
      result.status ? `Respuesta HTTP ${result.status}.` : (result.detail || null)
    );
  }
  return result;
}

/**
 * Registra una falla del servicio `kind`.
 *
 * Solo dispara alerta al alcanzar el umbral dentro de la ventana. Una falla
 * aislada no llega al relay.
 */
function recordFailure(kind: string, detail?: unknown): void {
  const now = Date.now();
  const bucket = (failures.get(kind) || []).filter((time) => now - time <= WINDOW_MS);
  bucket.push(now);
  failures.set(kind, bucket);
  if (bucket.length < MIN_FAILURES || now - (alertedAt.get(kind) || 0) < COOLDOWN_MS) return;

  alertedAt.set(kind, now);
  const message = `${bucket.length} fallas consecutivas en menos de 10 minutos.`;
  activityLog.critical('FreeFrame', `Incidente critico detectado: ${kind}.`, `${message} ${detail || ''}`);
  void sendAlert({
    kind,
    state: 'incidente',
    count: bucket.length,
    windowMinutes: WINDOW_MS / 60000,
    detail: String(detail || ''),
    occurredAt: new Date(now).toISOString()
  });
}

/**
 * Registra un exito del servicio `kind`.
 *
 * La recuperacion solo se anuncia si antes hubo un incidente alertado: avisar
 * de que algo que nunca fallo sigue funcionando es ruido.
 */
function recordSuccess(kind: string): void {
  const hadAlert = alertedAt.has(kind);
  failures.delete(kind);
  if (!hadAlert) return;
  alertedAt.delete(kind);
  activityLog.success('FreeFrame', `Servicio recuperado: ${kind}.`);
  void sendAlert({
    kind,
    state: 'recuperado',
    detail: '',
    occurredAt: new Date().toISOString()
  });
}

function reset(kind: string): void {
  failures.delete(kind);
}

/**
 * Alerta de prueba disparada a mano desde el registro de actividad.
 *
 * Va marcada como prueba y NO toca los contadores ni el cooldown: si probar la
 * conexion consumiera parte de la racha, una prueba podria enmascarar (o
 * inventar) un incidente real. Por eso no pasa por recordFailure.
 */
async function sendTestAlert(deps: AlertDependencies = {}): Promise<{ ok: boolean; status: string; message: string; detail?: string | null }> {
  const result = await postAlert(
    {
      kind: 'Prueba manual',
      state: 'prueba',
      test: true,
      detail: 'Prueba enviada desde el registro de actividad.',
      occurredAt: new Date().toISOString()
    },
    deps
  );

  if (result.ok) {
    activityLog.info('Alertas', 'Alerta de prueba entregada al intermediario.');
    return { ok: true, status: 'delivered', message: 'Alerta de prueba entregada.' };
  }
  if (result.reason === 'not_configured') {
    activityLog.warning('Alertas', 'No hay un intermediario de alertas configurado.');
    return {
      ok: false,
      status: 'not_configured',
      message: 'No hay alertas configuradas en este equipo o en el servidor.'
    };
  }

  activityLog.error(
    'Alertas',
    'La alerta de prueba no se pudo entregar.',
    result.status ? `Respuesta HTTP ${result.status}.` : (result.detail || null)
  );
  return {
    ok: false,
    status: 'failed',
    message: 'No se pudo entregar la alerta de prueba.',
    detail: result.status ? `HTTP ${result.status}` : (result.detail || null)
  };
}

/** Limpia el estado. Solo para tests. */
function resetAll() {
  failures.clear();
  alertedAt.clear();
}

module.exports = {
  recordFailure,
  recordSuccess,
  reset,
  resetAll,
  sendTestAlert,
  postAlert,
  relayConfig,
  MIN_FAILURES,
  WINDOW_MS,
  COOLDOWN_MS
};
