# freeframe-ingest

Servicio de ingesta de HLS ya transcodificado para FreeFrame.

## Para qué sirve

FreeFrame transcodifica todo lo que se le sube. En un servidor modesto eso
puede tardar horas por video. Este servicio permite que el HLS se genere en la
computadora del usuario (segundos, con aceleración por GPU cuando está
disponible) y se suba ya listo, sin que el servidor toque FFmpeg.

El resultado es indistinguible de un video procesado por el worker: mismo
prefijo en S3, mismas filas en la base, mismo reproductor.

## Cómo funciona

```
App de escritorio                 ingest (este servicio)         R2 / S3
      │                                    │                        │
      ├─ 1. POST /hls-ingest/initiate ────►│                        │
      │    (con el token de FreeFrame)     ├─ crea asset+version     │
      │◄─── asset_id, version_id, prefijo ─┤   en Postgres           │
      │                                    │                        │
      ├─ 2. POST /hls-ingest/presign-batch►│                        │
      │◄─── URLs firmadas (lotes de 400) ──┤                        │
      │                                    │                        │
      ├─ 3. PUT de cada archivo ───────────┼───────────────────────►│
      │    (directo, sin pasar por acá)    │                        │
      │                                    │                        │
      ├─ 4. POST /hls-ingest/complete ────►│                        │
      │                                    ├─ verifica el master ───►│
      │                                    ├─ marca 'ready'          │
      │◄─── status: ready ─────────────────┤                        │
```

Para publicar una nueva versión de un asset existente se usa
`POST /hls-ingest/assets/{asset_id}/versions` en lugar de `initiate`. El resto
del flujo (firmar, subir y completar) es exactamente el mismo y no activa el
worker de transcodificación de FreeFrame.

Los archivos de video **nunca pasan por este servicio**: van directo al
almacenamiento con URLs firmadas. Por acá solo viajan JSON de coordinación de
pocos KB, así que un límite de tamaño en el proxy (Cloudflare, por ejemplo) no
afecta.

## Requisitos

- Node 20 o superior (usa `fetch` y `crypto.randomUUID` nativos).
- Acceso de red a la base de datos de FreeFrame y al almacenamiento S3/R2.
- Las mismas credenciales que usa el servicio `api` de FreeFrame.

## Variables de entorno

| Variable | Obligatoria | Default | Qué es |
| --- | --- | --- | --- |
| `DATABASE_URL` | sí | — | La misma cadena que usa el servicio `api` |
| `JWT_SECRET` | sí | — | **Debe ser idéntico** al de FreeFrame |
| `JWT_ALGORITHM` | no | `HS256` | Solo cambiarlo si FreeFrame usa otro |
| `S3_BUCKET` | sí | — | Mismo bucket que FreeFrame |
| `S3_ENDPOINT` | sí | — | Endpoint de R2 o S3 |
| `S3_ACCESS_KEY` | sí | — | |
| `S3_SECRET_KEY` | sí | — | |
| `S3_REGION` | no | `auto` | `auto` para R2 |
| `PORT` | no | `8100` | |
| `MAX_UPLOAD_BYTES` | no | `0` | Límite por archivo; 0 = sin límite |
| `USER_CACHE_SECONDS` | no | `60` | Cuánto se cachea la validación de usuario |
| `SKIP_SCHEMA_CHECK` | no | `false` | Ver más abajo |

Si falta alguna obligatoria, el servicio **no arranca** y dice cuál.

### Relay de alertas críticas (opcional)

Todas son opcionales y solo de servidor. Si no se define ninguna, la
funcionalidad queda apagada y `POST /alerts/critical` responde **404**.

| Variable | Default | Qué es |
| --- | --- | --- |
| `CRITICAL_ALERT_TOKEN` | — | Token compartido con la aplicación de escritorio. Mínimo 32 caracteres |
| `CRITICAL_ALERT_TOKEN_SHA256` | — | Alternativa: el SHA-256 en hexadecimal del token, para no guardarlo en claro |
| `GOOGLE_CHAT_WEBHOOK_URL` | — | Webhook de la sala de Google Chat. Debe ser `https://chat.googleapis.com/...` |
| `CRITICAL_ALERT_TIMEOUT_MS` | `5000` | Timeout de la llamada al webhook |
| `CRITICAL_ALERT_RATE_MAX` | `10` | Alertas aceptadas por ventana |
| `CRITICAL_ALERT_RATE_WINDOW_SECONDS` | `600` | Duración de la ventana del límite |

`CRITICAL_ALERT_TOKEN` y `CRITICAL_ALERT_TOKEN_SHA256` son excluyentes: definir
las dos hace que el servicio no arranque.

Generar el token y su hash:

```bash
TOKEN=$(openssl rand -hex 32)
echo "CRITICAL_ALERT_TOKEN=$TOKEN"                                    # para el escritorio
echo "CRITICAL_ALERT_TOKEN_SHA256=$(printf %s "$TOKEN" | sha256sum | cut -d' ' -f1)"
```

Con token pero **sin** `GOOGLE_CHAT_WEBHOOK_URL`, el endpoint autentica y
responde `{"delivered":false,"reason":"not_configured"}`. Sirve para probar la
autenticación antes de tener la sala de Chat lista.

**El webhook nunca sale de acá.** No se copia al instalador de escritorio ni al
repositorio: quien lo tenga puede publicar en la sala sin ninguna otra
credencial, y un `.asar` se descomprime con un comando.

## Despliegue en Dokploy como aplicación

Este es el método recomendado. El sidecar se ejecuta como una aplicación
independiente y no modifica el Compose ni los contenedores de FreeFrame.

### 1. Crear la aplicación

En el mismo proyecto y ambiente de FreeFrame:

- Crear una **Application** con fuente **Drop**.
- Usar el nombre `freeframe-ingest`.
- En **Build Type**, elegir **Dockerfile**.
- **Dockerfile Path:** `Dockerfile`.
- **Docker Context Path:** `.`.
- Subir un zip que contenga en la raíz `Dockerfile`, `.dockerignore`,
  `package.json`, `package-lock.json` y `src/`.

No incluir `node_modules/`, tests ni archivos con variables de entorno.

### 2. Configurar Environment

Pegar las variables en la pestaña **Environment**, una por línea, con formato
`CLAVE=valor`. No usar `export`, comillas ni espacios alrededor de `=`.

Las seis obligatorias son:

```dotenv
DATABASE_URL=postgresql://...
JWT_SECRET=...
S3_BUCKET=...
S3_ENDPOINT=https://...
S3_ACCESS_KEY=...
S3_SECRET_KEY=...
```

También se pueden copiar `JWT_ALGORITHM=HS256`, `S3_REGION=auto` y
`PORT=8100`. No configurar `SKIP_SCHEMA_CHECK` en producción.

Guardar Environment no reemplaza el contenedor existente: hay que hacer
**Redeploy** para aplicar los cambios.

### 3. Verificar la red

En **Advanced**, dejar una réplica y mantener apagada la opción
**Detach from dokploy-network**. La conexión a Postgres usa el hostname interno
de Docker y no funciona fuera de esa red.

No hace falta publicar un puerto del host. El dominio de Dokploy se comunica
directamente con el puerto interno del servicio.

### 4. Configurar el dominio

- **Host:** `freeframe-ingest.tudominio.com`.
- **Path:** `/`.
- **Container Port:** `8100` (Dokploy propone 3000 por defecto; cambiarlo).
- **Strip Path:** apagado.
- **HTTPS / Certificate Type:** replicar la configuración del dominio de la API
  existente. Si Cloudflare termina TLS, usar HTTPS apagado y `none`.
- **Middlewares:** ninguno.

El nombre importa: la aplicación deduce esta dirección automáticamente cuando
sigue el patrón `freeframe-api.X` → `freeframe-ingest.X`. Si se usa otro nombre,
hay que escribirlo a mano en la aplicación de escritorio.

### 5. Desplegar y verificar

```bash
# Debe responder {"status":"ok"}
curl https://freeframe-ingest.tudominio.com/health

# Debe responder 401 (existe pero exige token), NO 404
curl -s -o /dev/null -w "%{http_code}\n" \
  -X POST https://freeframe-ingest.tudominio.com/hls-ingest/initiate
```

Si `/health` responde pero `initiate` da 404, el dominio está apuntando al
contenedor equivocado.

Si ambos endpoints dan 502 pero los logs muestran que el proceso escucha en
8100, revisar primero que el dominio use el puerto 8100 y que la aplicación no
esté separada de `dokploy-network`.

### 6. Configurar la aplicación de escritorio

En la pestaña **Subidas**, al conectar:

- **Servidor FreeFrame:** `https://freeframe-api.tudominio.com`
- **Servicio de subida:** dejar vacío si el nombre sigue el patrón; si no,
  escribir `https://freeframe-ingest.tudominio.com`

## Alertas críticas (`POST /alerts/critical`)

Relay entre la aplicación de escritorio y Google Chat. Existe para que el
webhook viva solo en el servidor.

A diferencia del resto del sidecar, **no usa el JWT de FreeFrame**: la alerta se
dispara justo cuando FreeFrame no responde, y validar el token exigiría
consultar la base del servicio que se está reportando como caído. Usa un token
compartido propio, comparado en tiempo constante.

Qué llega al endpoint, y qué no:

- **Sí:** incidentes confirmados (al menos **5 fallas consecutivas en 10
  minutos** del mismo servicio) y la recuperación posterior a un incidente ya
  alertado.
- **No:** errores aislados, timeouts sueltos ni fallos de red del usuario. La
  app los registra localmente y no los envía.
- **Sí, marcado como prueba:** el botón *Enviar alerta de prueba* del registro
  de actividad. No modifica contadores ni el período de silencio.

Defensas de la ruta:

- Token comparado con `timingSafeEqual` sobre hashes SHA-256, de largo fijo: el
  tiempo de respuesta no revela cuántos caracteres se acertaron.
- El 401 es idéntico para "sin cabecera" y "token incorrecto".
- Esquema **cerrado**: una clave desconocida es un rechazo (422), no un campo
  ignorado. `kind` y `state` son listas fijas.
- El servidor revalida el umbral: un `count` menor a 5 se rechaza aunque el
  cliente lo mande.
- Cuerpo máximo de 4 KB, muy por debajo del tope global de 2 MB.
- Límite de tasa por ventana deslizante. Se aplica **después** de autenticar y
  validar, para que un cuerpo malformado no consuma la cuota de un incidente
  real. Al superarlo: 429 con `Retry-After`.
- Timeout sobre la llamada al webhook, para que uno colgado no retenga sockets.
- El texto libre se limpia antes de publicarse: se quitan saltos de línea,
  marcado de Chat y credenciales que un mensaje de error pudiera arrastrar
  (firmas de S3, cabeceras `Bearer`).
- Errores genéricos hacia afuera. El token y la URL del webhook no aparecen en
  ninguna respuesta ni en los registros.

Respuestas: `200 {"delivered":true}`, `200 {"delivered":false,"reason":"not_configured"}`,
`401`, `413`, `422`, `429`, `502`.

Verificación tras desplegar:

```bash
# Sin token: 401. Nunca 404 si el relay está configurado.
curl -s -o /dev/null -w "%{http_code}\n" \
  -X POST https://freeframe-ingest.tudominio.com/alerts/critical

# Con token: publica un mensaje marcado [PRUEBA] en la sala.
curl -X POST https://freeframe-ingest.tudominio.com/alerts/critical \
  -H "Authorization: Bearer $CRITICAL_ALERT_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"kind":"Prueba manual","state":"prueba","test":true,
       "detail":"verificacion de despliegue",
       "occurredAt":"'"$(date -u +%Y-%m-%dT%H:%M:%SZ)"'"}'
```

### Configurar la aplicación de escritorio

El escritorio necesita dos variables de entorno; **ninguna es el webhook**:

```dotenv
CRITICAL_ALERT_RELAY_URL=https://freeframe-ingest.tudominio.com/alerts/critical
CRITICAL_ALERT_RELAY_TOKEN=<el mismo valor de CRITICAL_ALERT_TOKEN>
```

Se exige `https://`: en texto plano el token viajaría visible. Sin ambas
variables la app funciona igual, solo que las alertas quedan únicamente en el
registro local y el botón de prueba informa "no configurado".

## Comprobaciones al arrancar

Antes de aceptar peticiones, el servicio consulta `information_schema.columns`
y verifica que existan las 7 tablas y todas las columnas que necesita. Si
FreeFrame cambia su esquema en una actualización, **el contenedor no arranca** y
dice exactamente qué falta.

Esto es deliberado: es preferible que falle al desplegar y no a mitad de una
subida de dos mil archivos, dejando registros a medias en la base.

`SKIP_SCHEMA_CHECK=true` desactiva esa verificación. Solo tiene sentido para
diagnosticar; en producción dejarlo apagado.

## Seguridad

- **El token lo emite FreeFrame, este servicio solo lo valida.** No hay login
  propio ni credenciales adicionales.
- Se exige `type: "access"`, que el usuario esté activo y que `token_version`
  coincida. Un cambio de contraseña invalida los tokens acá también.
- Se exige rol **editor o superior** en el proyecto de destino.
- **El cliente nunca elige dónde escribe.** El prefijo lo calcula el servidor:
  `processed/{project_id}/{asset_id}/{version_id}`.
- Las rutas relativas se validan contra `^[a-zA-Z0-9._/-]+$` y se rechaza
  cualquier `..`, ruta absoluta o extensión fuera de `.m3u8`, `.ts` y `.jpg`.
- Solo se firman URLs de escritura (PUT), nunca de lectura ni borrado.
- El webhook de Google Chat solo existe en el entorno del servidor. La
  aplicación de escritorio nunca lo conoce y no está en el repositorio.
- El destino del relay es fijo y se valida contra `chat.googleapis.com`: aunque
  alguien logre escribir en el entorno, no puede convertirlo en un proxy de
  salida hacia un host arbitrario.

## Limitaciones conocidas

**No emite el evento en tiempo real.** El worker de FreeFrame publica un evento
por Redis al terminar de transcodificar, y la interfaz web lo usa para
refrescarse sola. Este servicio no lo hace. Consecuencia: si tenés la web
abierta durante una subida, el video aparece al recargar la página en vez de
solo. No afecta la reproducción.

**No sube el archivo original.** Solo el HLS. El botón de descarga de la web
apunta al `master.m3u8` en vez de al MP4 fuente.

## Cómo revertir

Eliminar el dominio y la aplicación `freeframe-ingest` en Dokploy.

FreeFrame no se entera: este servicio no modifica ningún archivo suyo ni monta
nada dentro de sus contenedores. Los videos ya subidos siguen funcionando, ya
que las filas en la base y los objetos en S3 son idénticos a los que genera el
worker.

Lo único que deja de andar es el botón de subir de la aplicación de escritorio.

## Desarrollo

```bash
npm install
npm test          # unitarios + flujo completo contra un Postgres temporal
npm start
```

Los tests levantan una instancia propia de PostgreSQL en un directorio
temporal, con puerto propio, y la destruyen al terminar. No tocan ninguna base
existente ni requieren permisos de administrador.
