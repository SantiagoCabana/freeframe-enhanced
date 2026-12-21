'use strict';

/**
 * Monitor de incidentes: umbral, recuperacion, relay y alerta de prueba.
 *
 * `fetch` se reemplaza por un doble que registra las llamadas, asi que ningun
 * test sale a la red ni necesita un token real. El modulo de registro se
 * intercepta por require.cache para no depender de Electron.
 */

const assert = require('assert');

const activityPath = require.resolve('../dist/main/core/activity-log');
const monitorPath = require.resolve('../dist/main/core/incident-monitor');

const events = [];
require.cache[activityPath] = {
  id: activityPath,
  filename: activityPath,
  loaded: true,
  exports: {
    info: (...args) => events.push(['info', ...args]),
    warning: (...args) => events.push(['warning', ...args]),
    critical: (...args) => events.push(['critical', ...args]),
    success: (...args) => events.push(['success', ...args]),
    error: (...args) => events.push(['error', ...args])
  },
  paths: []
};
delete require.cache[monitorPath];
const monitor = require(monitorPath);

const RELAY = { url: 'https://ingest.example/alerts/critical', token: 'z'.repeat(48) };

let pass = 0;
let fail = 0;

function check(name, condition, detail) {
  if (condition) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ''}`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    fail += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${error.message}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

/** Doble de fetch: registra las llamadas y responde lo indicado. */
function fakeFetch({ status = 200, body = { delivered: true }, throws = null } = {}) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({
      url,
      headers: options?.headers || {},
      payload: options?.body ? JSON.parse(options.body) : null,
      signal: options?.signal
    });
    if (throws) throw new Error(throws);
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

/** Instala un fetch global falso mientras corre `run`. */
async function withFetch(fake, run) {
  const original = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    await run(fake);
  } finally {
    globalThis.fetch = original;
  }
}

/** Espera a que se drenen las promesas pendientes del envio en segundo plano. */
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function resetState() {
  monitor.resetAll();
  events.length = 0;
}

async function main() {
  // --- Umbral ---------------------------------------------------------------
  section('Umbral de incidente');

  check('el umbral son 5 fallas', monitor.MIN_FAILURES === 5);
  check('la ventana son 10 minutos', monitor.WINDOW_MS === 10 * 60 * 1000);

  await checkAsync('cuatro fallas no generan incidente ni alerta', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      process.env.CRITICAL_ALERT_RELAY_URL = RELAY.url;
      process.env.CRITICAL_ALERT_RELAY_TOKEN = RELAY.token;
      for (let i = 0; i < 4; i += 1) monitor.recordFailure('API de FreeFrame', 'sin respuesta');
      await flush();
      assert.strictEqual(events.length, 0, `eventos: ${JSON.stringify(events)}`);
      assert.strictEqual(spy.calls.length, 0, `llamadas: ${spy.calls.length}`);
    });
  });

  await checkAsync('una falla aislada no llega al relay', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      monitor.recordFailure('API de FreeFrame', 'timeout');
      await flush();
      assert.strictEqual(spy.calls.length, 0, `llamadas: ${spy.calls.length}`);
    });
  });

  await checkAsync('un exito intermedio reinicia la racha', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      for (let i = 0; i < 4; i += 1) monitor.recordFailure('API de FreeFrame', 'sin respuesta');
      monitor.reset('API de FreeFrame');
      for (let i = 0; i < 4; i += 1) monitor.recordFailure('API de FreeFrame', 'sin respuesta');
      await flush();
      assert.strictEqual(spy.calls.length, 0, `llamadas: ${spy.calls.length}`);
      monitor.recordFailure('API de FreeFrame', 'sin respuesta');
      await flush();
      assert.strictEqual(spy.calls.length, 1, `llamadas: ${spy.calls.length}`);
    });
  });

  await checkAsync('la quinta falla genera incidente y una sola alerta', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      for (let i = 0; i < 5; i += 1) monitor.recordFailure('API de FreeFrame', 'HTTP 503');
      await flush();
      assert.strictEqual(events.filter(([level]) => level === 'critical').length, 1, 'un solo critico');
      assert.strictEqual(spy.calls.length, 1, `llamadas: ${spy.calls.length}`);
      const payload = spy.calls[0].payload;
      assert.strictEqual(payload.state, 'incidente');
      assert.strictEqual(payload.kind, 'API de FreeFrame');
      assert.strictEqual(payload.count, 5);
      assert.strictEqual(payload.windowMinutes, 10);
      assert.ok(!('test' in payload), 'un incidente real no va marcado como prueba');
    });
  });

  await checkAsync('el cooldown evita repetir la alerta', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      for (let i = 0; i < 12; i += 1) monitor.recordFailure('Subidas a FreeFrame', 'HTTP 500');
      await flush();
      assert.strictEqual(spy.calls.length, 1, `llamadas: ${spy.calls.length}`);
    });
  });

  await checkAsync('cada servicio lleva su propio conteo', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      for (let i = 0; i < 4; i += 1) monitor.recordFailure('API de FreeFrame', 'x');
      for (let i = 0; i < 4; i += 1) monitor.recordFailure('Subidas a FreeFrame', 'x');
      await flush();
      assert.strictEqual(spy.calls.length, 0, 'ocho fallas repartidas no son un incidente');
    });
  });

  // --- Recuperacion ---------------------------------------------------------
  section('Recuperacion');

  await checkAsync('la recuperacion tras un incidente se avisa', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      for (let i = 0; i < 5; i += 1) monitor.recordFailure('API de FreeFrame', 'HTTP 503');
      await flush();
      monitor.recordSuccess('API de FreeFrame');
      await flush();
      assert.strictEqual(spy.calls.length, 2, `llamadas: ${spy.calls.length}`);
      assert.strictEqual(spy.calls[1].payload.state, 'recuperado');
      assert.strictEqual(events.filter(([level]) => level === 'success').length, 1);
    });
  });

  await checkAsync('un exito sin incidente previo no genera alerta', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      monitor.recordSuccess('API de FreeFrame');
      monitor.recordFailure('API de FreeFrame', 'x');
      monitor.recordSuccess('API de FreeFrame');
      await flush();
      assert.strictEqual(spy.calls.length, 0, `llamadas: ${spy.calls.length}`);
    });
  });

  // --- Transporte -----------------------------------------------------------
  section('Transporte hacia el relay');

  await checkAsync('la peticion lleva el bearer y va por HTTPS', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      for (let i = 0; i < 5; i += 1) monitor.recordFailure('API de FreeFrame', 'x');
      await flush();
      const call = spy.calls[0];
      assert.ok(call.url.startsWith('https://'), call.url);
      assert.strictEqual(call.headers.authorization, `Bearer ${RELAY.token}`);
      assert.strictEqual(call.headers['content-type'], 'application/json');
      assert.ok(call.signal, 'deberia enviar un AbortSignal (timeout)');
    });
  });

  await checkAsync('sin configuracion no se intenta ningun envio', async () => {
    resetState();
    const spy = fakeFetch();
    delete process.env.CRITICAL_ALERT_RELAY_URL;
    delete process.env.CRITICAL_ALERT_RELAY_TOKEN;
    await withFetch(spy, async () => {
      for (let i = 0; i < 5; i += 1) monitor.recordFailure('API de FreeFrame', 'x');
      await flush();
      assert.strictEqual(spy.calls.length, 0, `llamadas: ${spy.calls.length}`);
      // El registro local funciona igual: el relay nunca es obligatorio.
      assert.strictEqual(events.filter(([level]) => level === 'critical').length, 1);
    });
  });

  check('una URL http se rechaza', monitor.relayConfig({
    CRITICAL_ALERT_RELAY_URL: 'http://ingest.example/alerts/critical',
    CRITICAL_ALERT_RELAY_TOKEN: RELAY.token
  }) === null);

  check('sin token se rechaza', monitor.relayConfig({
    CRITICAL_ALERT_RELAY_URL: RELAY.url
  }) === null);

  check('con URL https y token queda activo', monitor.relayConfig({
    CRITICAL_ALERT_RELAY_URL: RELAY.url,
    CRITICAL_ALERT_RELAY_TOKEN: RELAY.token
  })?.url === RELAY.url);

  await checkAsync('un fallo del relay se registra sin romper el flujo', async () => {
    resetState();
    process.env.CRITICAL_ALERT_RELAY_URL = RELAY.url;
    process.env.CRITICAL_ALERT_RELAY_TOKEN = RELAY.token;
    await withFetch(fakeFetch({ status: 502, body: {} }), async () => {
      for (let i = 0; i < 5; i += 1) monitor.recordFailure('API de FreeFrame', 'x');
      await flush();
      assert.strictEqual(events.filter(([level]) => level === 'error').length, 1, 'deberia registrar el fallo');
      assert.strictEqual(events.filter(([level]) => level === 'critical').length, 1, 'el incidente igual se registra');
    });
  });

  await checkAsync('el mensaje de fallo no incluye el token', async () => {
    resetState();
    await withFetch(fakeFetch({ throws: `fallo llamando a ${RELAY.url}` }), async () => {
      for (let i = 0; i < 5; i += 1) monitor.recordFailure('API de FreeFrame', 'x');
      await flush();
      assert.ok(!JSON.stringify(events).includes(RELAY.token), 'el token aparece en el registro');
    });
  });

  // --- Alerta de prueba manual ----------------------------------------------
  section('Alerta de prueba manual');

  await checkAsync('la prueba va marcada y con kind propio', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      const result = await monitor.sendTestAlert();
      assert.strictEqual(result.ok, true, JSON.stringify(result));
      assert.strictEqual(result.status, 'delivered');
      assert.strictEqual(spy.calls.length, 1);
      const payload = spy.calls[0].payload;
      assert.strictEqual(payload.test, true);
      assert.strictEqual(payload.state, 'prueba');
      assert.strictEqual(payload.kind, 'Prueba manual');
      assert.ok(!('count' in payload), 'la prueba no declara conteo de fallas');
    });
  });

  await checkAsync('la prueba NO altera el conteo de incidentes', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      // Cuatro fallas reales, luego varias pruebas: no debe dispararse nada.
      for (let i = 0; i < 4; i += 1) monitor.recordFailure('API de FreeFrame', 'x');
      await monitor.sendTestAlert();
      await monitor.sendTestAlert();
      await monitor.sendTestAlert();
      await flush();
      const incidents = spy.calls.filter((c) => c.payload.state === 'incidente');
      assert.strictEqual(incidents.length, 0, 'las pruebas no deben contar como fallas');
      assert.strictEqual(events.filter(([level]) => level === 'critical').length, 0);

      // La quinta falla real sigue siendo la que dispara el incidente.
      monitor.recordFailure('API de FreeFrame', 'x');
      await flush();
      assert.strictEqual(
        spy.calls.filter((c) => c.payload.state === 'incidente').length,
        1,
        'la quinta falla real debe alertar'
      );
    });
  });

  await checkAsync('la prueba NO consume el cooldown de un incidente', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      await monitor.sendTestAlert();
      for (let i = 0; i < 5; i += 1) monitor.recordFailure('API de FreeFrame', 'x');
      await flush();
      assert.strictEqual(
        spy.calls.filter((c) => c.payload.state === 'incidente').length,
        1,
        'el incidente posterior a una prueba debe alertar igual'
      );
    });
  });

  await checkAsync('la prueba no marca el servicio como recuperado', async () => {
    resetState();
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      for (let i = 0; i < 5; i += 1) monitor.recordFailure('API de FreeFrame', 'x');
      await flush();
      await monitor.sendTestAlert();
      const recovered = spy.calls.filter((c) => c.payload.state === 'recuperado');
      assert.strictEqual(recovered.length, 0, 'una prueba no es una recuperacion');
    });
  });

  await checkAsync('informa "no configurado" cuando falta el relay local', async () => {
    resetState();
    delete process.env.CRITICAL_ALERT_RELAY_URL;
    delete process.env.CRITICAL_ALERT_RELAY_TOKEN;
    const spy = fakeFetch();
    await withFetch(spy, async () => {
      const result = await monitor.sendTestAlert();
      assert.strictEqual(result.ok, false);
      assert.strictEqual(result.status, 'not_configured');
      assert.strictEqual(spy.calls.length, 0, 'no deberia intentar el envio');
      assert.strictEqual(events.filter(([level]) => level === 'warning').length, 1);
    });
  });

  await checkAsync('informa "no configurado" si el servidor no tiene webhook', async () => {
    resetState();
    process.env.CRITICAL_ALERT_RELAY_URL = RELAY.url;
    process.env.CRITICAL_ALERT_RELAY_TOKEN = RELAY.token;
    await withFetch(fakeFetch({ status: 200, body: { delivered: false, reason: 'not_configured' } }), async () => {
      const result = await monitor.sendTestAlert();
      assert.strictEqual(result.ok, false, JSON.stringify(result));
      assert.strictEqual(result.status, 'not_configured');
    });
  });

  await checkAsync('informa fallo cuando el relay devuelve 401', async () => {
    resetState();
    await withFetch(fakeFetch({ status: 401, body: {} }), async () => {
      const result = await monitor.sendTestAlert();
      assert.strictEqual(result.ok, false);
      assert.strictEqual(result.status, 'failed');
      assert.ok(result.detail?.includes('401'), JSON.stringify(result));
    });
  });

  await checkAsync('informa fallo cuando el relay limita por tasa (429)', async () => {
    resetState();
    await withFetch(fakeFetch({ status: 429, body: {} }), async () => {
      const result = await monitor.sendTestAlert();
      assert.strictEqual(result.status, 'failed');
    });
  });

  await checkAsync('informa fallo cuando la red no responde', async () => {
    resetState();
    await withFetch(fakeFetch({ throws: 'The operation was aborted' }), async () => {
      const result = await monitor.sendTestAlert();
      assert.strictEqual(result.ok, false);
      assert.strictEqual(result.status, 'failed');
      assert.strictEqual(events.filter(([level]) => level === 'error').length, 1);
    });
  });

  await checkAsync('el resultado de la prueba nunca incluye el token', async () => {
    resetState();
    const results = [];
    await withFetch(fakeFetch({ status: 500, body: {} }), async () => {
      results.push(await monitor.sendTestAlert());
    });
    await withFetch(fakeFetch(), async () => {
      results.push(await monitor.sendTestAlert());
    });
    assert.ok(!JSON.stringify(results).includes(RELAY.token), 'el token aparece en el resultado');
  });

  delete process.env.CRITICAL_ALERT_RELAY_URL;
  delete process.env.CRITICAL_ALERT_RELAY_TOKEN;
  delete require.cache[monitorPath];
  delete require.cache[activityPath];

  console.log(`\n=== incident-monitor: ${pass} PASS, ${fail} FAIL ===`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
