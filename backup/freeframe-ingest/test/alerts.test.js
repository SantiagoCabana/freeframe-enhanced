'use strict';

/**
 * Relay de alertas criticas: autenticacion, validacion, limite de tasa y
 * entrega.
 *
 * No necesita Postgres: la ruta no toca la base a proposito (se dispara cuando
 * FreeFrame no responde). El webhook de Google Chat se inyecta como un fetch
 * falso, asi que ningun test sale a la red ni requiere credenciales.
 */

const assert = require('assert');
const crypto = require('crypto');

const config = require('../src/config');
const alerts = require('../src/routes/criticalAlert');
const { createServer } = require('../src/server');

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

const TOKEN = 'a'.repeat(48);
const WEBHOOK = 'https://chat.googleapis.com/v1/spaces/AAA/messages?key=k&token=t';

/** fetch falso: registra las llamadas y responde lo que se le indique. */
function fakeFetch({ status = 200, throws = null } = {}) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, options, body: options?.body ? JSON.parse(options.body) : null });
    if (throws) throw new Error(throws);
    return { ok: status >= 200 && status < 300, status, json: async () => ({}) };
  };
  fn.calls = calls;
  return fn;
}

function baseConfig(overrides = {}) {
  return {
    port: 0,
    databaseUrl: 'postgresql://unused',
    jwtSecret: 'x',
    jwtAlgorithm: 'HS256',
    s3: { bucket: 'b', endpoint: 'https://e', region: 'auto', accessKeyId: 'k', secretAccessKey: 's' },
    maxUploadBytes: 0,
    userCacheSeconds: 60,
    skipSchemaCheck: true,
    alerts: {
      token: TOKEN,
      tokenSha256: null,
      webhookUrl: WEBHOOK,
      timeoutMs: 5000,
      rateLimit: { windowMs: 600000, max: 10 },
      ...overrides
    }
  };
}

function validIncident(overrides = {}) {
  return {
    kind: 'API de FreeFrame',
    state: 'incidente',
    count: 5,
    windowMinutes: 10,
    detail: 'HTTP 500',
    occurredAt: new Date().toISOString(),
    ...overrides
  };
}

/** Servidor real sobre un puerto efimero, con el webhook mockeado. */
async function withServer(cfg, deps, run) {
  const server = createServer(cfg, { alerts: deps });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const call = async (pathname, { token, body, rawBody, headers = {} } = {}) => {
    const finalHeaders = { 'Content-Type': 'application/json', ...headers };
    if (token !== undefined) finalHeaders.Authorization = `Bearer ${token}`;
    const response = await fetch(`${baseUrl}${pathname}`, {
      method: 'POST',
      headers: finalHeaders,
      body: rawBody !== undefined ? rawBody : (body === undefined ? undefined : JSON.stringify(body))
    });
    const text = await response.text();
    let json = null;
    if (text) { try { json = JSON.parse(text); } catch { json = { raw: text }; } }
    return { status: response.status, body: json, headers: response.headers };
  };

  try {
    await run(call, baseUrl);
  } finally {
    server.close();
    await new Promise((resolve) => server.once('close', resolve));
  }
}

async function main() {
  // --- Configuracion ---------------------------------------------------------
  section('Configuracion del relay');

  const ENV_BASE = {
    DATABASE_URL: 'postgresql://u:p@h:5432/d',
    JWT_SECRET: 'x',
    S3_BUCKET: 'b',
    S3_ENDPOINT: 'https://e',
    S3_ACCESS_KEY: 'k',
    S3_SECRET_KEY: 's'
  };

  check('sin variables el relay queda apagado', config.load({ ...ENV_BASE }).alerts === null);

  check(
    'con token queda activo',
    config.load({ ...ENV_BASE, CRITICAL_ALERT_TOKEN: TOKEN }).alerts?.token === TOKEN
  );

  check('un token corto es rechazado', (() => {
    try { config.load({ ...ENV_BASE, CRITICAL_ALERT_TOKEN: 'corto' }); return false; } catch { return true; }
  })());

  check('token y hash a la vez es rechazado', (() => {
    try {
      config.load({ ...ENV_BASE, CRITICAL_ALERT_TOKEN: TOKEN, CRITICAL_ALERT_TOKEN_SHA256: 'a'.repeat(64) });
      return false;
    } catch { return true; }
  })());

  check('un hash que no es SHA-256 hex es rechazado', (() => {
    try { config.load({ ...ENV_BASE, CRITICAL_ALERT_TOKEN_SHA256: 'no-es-hash' }); return false; } catch { return true; }
  })());

  check('un webhook fuera de chat.googleapis.com es rechazado', (() => {
    try {
      config.load({ ...ENV_BASE, CRITICAL_ALERT_TOKEN: TOKEN, GOOGLE_CHAT_WEBHOOK_URL: 'https://atacante.example/x' });
      return false;
    } catch { return true; }
  })());

  check('un webhook http (sin TLS) es rechazado', (() => {
    try {
      config.load({ ...ENV_BASE, CRITICAL_ALERT_TOKEN: TOKEN, GOOGLE_CHAT_WEBHOOK_URL: 'http://chat.googleapis.com/x' });
      return false;
    } catch { return true; }
  })());

  check(
    'acepta configuracion por hash',
    config.load({ ...ENV_BASE, CRITICAL_ALERT_TOKEN_SHA256: 'A'.repeat(64) }).alerts?.tokenSha256 === 'a'.repeat(64)
  );

  // --- Ruta ausente sin configuracion ---------------------------------------
  section('La ruta no existe si el relay esta apagado');

  await withServer({ ...baseConfig(), alerts: null }, {}, async (call) => {
    const res = await call('/alerts/critical', { token: TOKEN, body: validIncident() });
    check('sin configuracion responde 404', res.status === 404, `fue ${res.status}`);
  });

  // --- Autenticacion --------------------------------------------------------
  section('Autenticacion');

  await withServer(baseConfig(), { fetch: fakeFetch() }, async (call) => {
    const noAuth = await call('/alerts/critical', { body: validIncident() });
    check('sin token devuelve 401', noAuth.status === 401, `fue ${noAuth.status}`);

    const badToken = await call('/alerts/critical', { token: 'b'.repeat(48), body: validIncident() });
    check('token equivocado devuelve 401', badToken.status === 401, `fue ${badToken.status}`);

    check(
      'el 401 no distingue entre falta de token y token invalido',
      noAuth.body?.detail === badToken.body?.detail && noAuth.body?.detail === 'Unauthorized',
      JSON.stringify([noAuth.body, badToken.body])
    );

    const prefix = await call('/alerts/critical', { token: TOKEN.slice(0, 20), body: validIncident() });
    check('un prefijo correcto del token no alcanza', prefix.status === 401, `fue ${prefix.status}`);

    const longer = await call('/alerts/critical', { token: `${TOKEN}extra`, body: validIncident() });
    check('un token mas largo es rechazado sin lanzar', longer.status === 401, `fue ${longer.status}`);

    const wrongScheme = await call('/alerts/critical', {
      body: validIncident(),
      headers: { Authorization: `Token ${TOKEN}` }
    });
    check('otro esquema que no sea Bearer devuelve 401', wrongScheme.status === 401, `fue ${wrongScheme.status}`);

    const ok = await call('/alerts/critical', { token: TOKEN, body: validIncident() });
    check('el token correcto es aceptado', ok.status === 200, `fue ${ok.status}`);
  });

  await withServer(
    baseConfig({ token: null, tokenSha256: crypto.createHash('sha256').update(TOKEN).digest('hex') }),
    { fetch: fakeFetch() },
    async (call) => {
      const ok = await call('/alerts/critical', { token: TOKEN, body: validIncident() });
      check('el modo hash acepta el token correcto', ok.status === 200, `fue ${ok.status}`);
      const bad = await call('/alerts/critical', { token: 'b'.repeat(48), body: validIncident() });
      check('el modo hash rechaza el token equivocado', bad.status === 401, `fue ${bad.status}`);
    }
  );

  check('constantTimeEquals acepta iguales', alerts.constantTimeEquals(TOKEN, TOKEN) === true);
  check('constantTimeEquals rechaza distintos', alerts.constantTimeEquals(TOKEN, 'x') === false);
  check(
    'constantTimeEqualsHash no lanza con un hash malformado',
    alerts.constantTimeEqualsHash(TOKEN, 'zz') === false
  );

  // --- Validacion -----------------------------------------------------------
  section('Validacion del cuerpo');

  await withServer(baseConfig(), { fetch: fakeFetch() }, async (call) => {
    const cases = [
      ['cuerpo ausente', undefined],
      ['cuerpo que no es objeto', 'texto'],
      ['array en vez de objeto', [1, 2]],
      ['kind desconocido', validIncident({ kind: 'Otro servicio' })],
      ['state desconocido', validIncident({ state: 'quizas' })],
      ['campo inesperado', { ...validIncident(), webhookUrl: 'https://atacante.example' }],
      ['count por debajo del umbral', validIncident({ count: 4 })],
      ['count no entero', validIncident({ count: 5.5 })],
      ['count absurdo', validIncident({ count: 100000 })],
      ['windowMinutes fuera de rango', validIncident({ windowMinutes: 600 })],
      ['detail que no es texto', validIncident({ detail: { a: 1 } })],
      ['detail demasiado largo', validIncident({ detail: 'x'.repeat(501) })],
      ['occurredAt ausente', { kind: 'API de FreeFrame', state: 'incidente', count: 5, windowMinutes: 10 }],
      ['occurredAt que no es fecha', validIncident({ occurredAt: 'ayer' })],
      ['recuperado con count', { kind: 'API de FreeFrame', state: 'recuperado', count: 5, occurredAt: new Date().toISOString() }],
      ['prueba sin marca test', { kind: 'Prueba manual', state: 'prueba', occurredAt: new Date().toISOString() }],
      ['marca test en un incidente', validIncident({ test: true })],
      ['kind de prueba con state de incidente', validIncident({ kind: 'Prueba manual' })]
    ];

    for (const [label, body] of cases) {
      const res = await call('/alerts/critical', { token: TOKEN, body });
      check(`rechaza ${label}`, res.status === 422 || res.status === 400, `fue ${res.status}`);
    }

    const notJson = await call('/alerts/critical', { token: TOKEN, rawBody: '{no es json' });
    check('rechaza JSON malformado', notJson.status === 400, `fue ${notJson.status}`);

    const recovered = await call('/alerts/critical', {
      token: TOKEN,
      body: { kind: 'Subidas a FreeFrame', state: 'recuperado', detail: '', occurredAt: new Date().toISOString() }
    });
    check('acepta una recuperacion valida', recovered.status === 200, `fue ${recovered.status}`);
  });

  check('parseBody normaliza occurredAt a ISO', (() => {
    const parsed = alerts.parseBody(validIncident({ occurredAt: '2026-01-02T03:04:05.000Z' }));
    return parsed.occurredAt === '2026-01-02T03:04:05.000Z';
  })());

  // --- Tamano del cuerpo ----------------------------------------------------
  section('Tope de tamano');

  await withServer(baseConfig(), { fetch: fakeFetch() }, async (call) => {
    // Se rechaza por tamano antes de mirar el esquema: el campo de relleno es
    // desconocido y daria 422, pero el 413 llega primero.
    const big = await call('/alerts/critical', {
      token: TOKEN,
      body: { ...validIncident(), relleno: 'x'.repeat(alerts.MAX_ALERT_BYTES) }
    });
    check('un cuerpo sobre el tope devuelve 413', big.status === 413, `fue ${big.status}`);

    // El tope propio es mucho menor que el global de 2 MB del servidor.
    check('el tope de la ruta es menor que el global', alerts.MAX_ALERT_BYTES < 2 * 1024 * 1024);

    const normal = await call('/alerts/critical', { token: TOKEN, body: validIncident({ detail: 'x'.repeat(500) }) });
    check('un detail en el limite sigue pasando', normal.status === 200, `fue ${normal.status}`);
  });

  // --- Limite de tasa -------------------------------------------------------
  section('Limite de tasa');

  await withServer(baseConfig({ rateLimit: { windowMs: 600000, max: 3 } }), { fetch: fakeFetch() }, async (call) => {
    const statuses = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await call('/alerts/critical', { token: TOKEN, body: validIncident() });
      statuses.push(res.status);
    }
    check(
      'las primeras 3 pasan y las siguientes dan 429',
      JSON.stringify(statuses) === JSON.stringify([200, 200, 200, 429, 429]),
      JSON.stringify(statuses)
    );
  });

  await withServer(baseConfig({ rateLimit: { windowMs: 600000, max: 1 } }), { fetch: fakeFetch() }, async (call) => {
    await call('/alerts/critical', { token: TOKEN, body: validIncident() });
    const limited = await call('/alerts/critical', { token: TOKEN, body: validIncident() });
    check('el 429 incluye Retry-After', Boolean(limited.headers.get('retry-after')), 'sin header');
  });

  await withServer(baseConfig({ rateLimit: { windowMs: 600000, max: 2 } }), { fetch: fakeFetch() }, async (call) => {
    // Cuerpos invalidos y no autorizados no deben gastar la cuota.
    await call('/alerts/critical', { token: TOKEN, body: validIncident({ count: 1 }) });
    await call('/alerts/critical', { token: 'b'.repeat(48), body: validIncident() });
    const first = await call('/alerts/critical', { token: TOKEN, body: validIncident() });
    const second = await call('/alerts/critical', { token: TOKEN, body: validIncident() });
    check(
      'peticiones rechazadas no consumen la cuota',
      first.status === 200 && second.status === 200,
      `${first.status}/${second.status}`
    );
  });

  const limiter = alerts.createRateLimiter({ windowMs: 1000, max: 1 });
  check('el limitador acepta el primer intento', limiter.check(0).allowed === true);
  check('el limitador bloquea dentro de la ventana', limiter.check(500).allowed === false);
  check('el limitador libera al pasar la ventana', limiter.check(2000).allowed === true);

  // --- Entrega --------------------------------------------------------------
  section('Entrega al webhook');

  await checkAsync('la alerta llega al webhook configurado', async () => {
    const spy = fakeFetch();
    await withServer(baseConfig(), { fetch: spy }, async (call) => {
      const res = await call('/alerts/critical', { token: TOKEN, body: validIncident({ detail: 'HTTP 503' }) });
      assert.strictEqual(res.status, 200, `status ${res.status}`);
      assert.strictEqual(res.body.delivered, true);
      assert.strictEqual(spy.calls.length, 1, `llamadas: ${spy.calls.length}`);
      assert.strictEqual(spy.calls[0].url, WEBHOOK);
      const card = spy.calls[0].body.cardsV2?.[0];
      assert.strictEqual(card.cardId, 'freeframe-alert-critical');
      assert.strictEqual(card.card.header.title, '🚨 INCIDENTE CRÍTICO');
      assert.strictEqual(card.card.header.subtitle, 'API de FreeFrame');
      assert.ok(JSON.stringify(card).includes('5 fallas consecutivas'), JSON.stringify(card));
      assert.ok(!('text' in spy.calls[0].body), 'no debe enviarse como mensaje de texto plano');
    });
  });

  await checkAsync('la alerta de prueba va marcada como prueba', async () => {
    const spy = fakeFetch();
    await withServer(baseConfig(), { fetch: spy }, async (call) => {
      const res = await call('/alerts/critical', {
        token: TOKEN,
        body: {
          kind: 'Prueba manual',
          state: 'prueba',
          test: true,
          detail: 'Prueba enviada desde el registro de actividad.',
          occurredAt: new Date().toISOString()
        }
      });
      assert.strictEqual(res.status, 200, `status ${res.status}`);
      const card = spy.calls[0].body.cardsV2?.[0];
      assert.strictEqual(card.cardId, 'freeframe-alert-test');
      assert.strictEqual(card.card.header.title, '🧪 PRUEBA DE ALERTAS');
      assert.ok(JSON.stringify(card).includes('No corresponde a ningún incidente real'), JSON.stringify(card));
    });
  });

  await checkAsync('la recuperacion se distingue del incidente', async () => {
    const spy = fakeFetch();
    await withServer(baseConfig(), { fetch: spy }, async (call) => {
      await call('/alerts/critical', {
        token: TOKEN,
        body: { kind: 'API de FreeFrame', state: 'recuperado', occurredAt: new Date().toISOString() }
      });
      const card = spy.calls[0].body.cardsV2?.[0];
      assert.strictEqual(card.cardId, 'freeframe-alert-recovered');
      assert.strictEqual(card.card.header.title, '✅ SERVICIO RECUPERADO');
    });
  });

  await checkAsync('sin webhook responde not_configured y no llama a nadie', async () => {
    const spy = fakeFetch();
    await withServer(baseConfig({ webhookUrl: null }), { fetch: spy }, async (call) => {
      const res = await call('/alerts/critical', { token: TOKEN, body: validIncident() });
      assert.strictEqual(res.status, 200, `status ${res.status}`);
      assert.strictEqual(res.body.delivered, false);
      assert.strictEqual(res.body.reason, 'not_configured');
      assert.strictEqual(spy.calls.length, 0, 'no deberia llamar al webhook');
    });
  });

  await checkAsync('un fallo del webhook devuelve 502 generico', async () => {
    await withServer(baseConfig(), { fetch: fakeFetch({ status: 500 }) }, async (call) => {
      const res = await call('/alerts/critical', { token: TOKEN, body: validIncident() });
      assert.strictEqual(res.status, 502, `status ${res.status}`);
      assert.strictEqual(res.body.detail, 'Alert delivery failed');
    });
  });

  await checkAsync('un timeout del webhook no filtra detalles', async () => {
    await withServer(baseConfig(), { fetch: fakeFetch({ throws: 'The operation was aborted' }) }, async (call) => {
      const res = await call('/alerts/critical', { token: TOKEN, body: validIncident() });
      assert.strictEqual(res.status, 502, `status ${res.status}`);
      assert.ok(!JSON.stringify(res.body).includes('aborted'), JSON.stringify(res.body));
    });
  });

  await checkAsync('el timeout configurado se aplica a la peticion', async () => {
    const spy = fakeFetch();
    await withServer(baseConfig({ timeoutMs: 1234 }), { fetch: spy }, async (call) => {
      await call('/alerts/critical', { token: TOKEN, body: validIncident() });
      assert.ok(spy.calls[0].options.signal, 'deberia enviar un AbortSignal');
    });
  });

  // --- No filtracion de secretos --------------------------------------------
  section('No filtracion de secretos');

  await checkAsync('ninguna respuesta contiene el token ni el webhook', async () => {
    const spy = fakeFetch();
    await withServer(baseConfig(), { fetch: spy }, async (call) => {
      const bodies = [];
      bodies.push(await call('/alerts/critical', { token: TOKEN, body: validIncident() }));
      bodies.push(await call('/alerts/critical', { token: 'b'.repeat(48), body: validIncident() }));
      bodies.push(await call('/alerts/critical', { token: TOKEN, body: validIncident({ count: 1 }) }));
      const serialized = JSON.stringify(bodies.map((r) => r.body));
      assert.ok(!serialized.includes(TOKEN), 'la respuesta incluye el token');
      assert.ok(!serialized.includes('chat.googleapis.com'), 'la respuesta incluye el webhook');
    });
  });

  check('sanitizeText oculta una firma de S3', (() => {
    const out = alerts.sanitizeText('fallo en https://r2.example/x?X-Amz-Signature=abc123&y=1');
    return !out.includes('abc123');
  })());

  check('sanitizeText oculta un bearer', (() => {
    const out = alerts.sanitizeText('Authorization: Bearer eyJhbGciOi.secreto');
    return !out.includes('secreto');
  })());

  check('sanitizeText quita saltos de linea', alerts.sanitizeText('a\nb\rc') === 'a b c');

  check('la tarjeta no incluye marcado inyectado de Chat', (() => {
    const msg = alerts.buildMessage(alerts.parseBody(validIncident({ detail: '*negrita* `code`' })));
    const serialized = JSON.stringify(msg);
    return !serialized.includes('*') && !serialized.includes('`');
  })());

  check('el detalle de la tarjeta escapa ampersands', (() => {
    const msg = alerts.buildMessage(alerts.parseBody(validIncident({ detail: 'A & B' })));
    return JSON.stringify(msg).includes('A &amp; B');
  })());

  console.log(`\n=== alertas: ${pass} PASS, ${fail} FAIL ===`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
