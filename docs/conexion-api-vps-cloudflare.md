# Respuestas 403 al conectar con servicios detrás de Cloudflare

## Problema observado

Las solicitudes a un servicio del VPS protegido por Cloudflare pueden recibir HTTP 403 antes de llegar a la aplicación. En el caso investigado, la API de Dokploy respondió así a solicitudes con el identificador predeterminado de Python `urllib` y en una ocasión se observó el código 1010. Esto es un ejemplo de un problema de acceso al servicio, no una solución específica de Dokploy ni una prueba de que todos los 403 del VPS tengan la misma causa. El registro anterior está en `~/.local/share/opencode/research/2026-11-09-cloudflare-1010-dokploy.md`.

También hubo un error independiente al construir la URL: el valor `URL` del archivo local podía incluir una ruta del dashboard. Añadir `/api/...` al final de esa ruta produce una dirección incorrecta y puede devolver HTTP 404. Para la API se debe usar solamente el origen: esquema y host, con su puerto si corresponde.

## Solución comprobada

Para solicitudes automatizadas autorizadas a servicios del VPS, identificar el cliente con un `User-Agent` descriptivo y verificar que la URL usa el origen y la ruta API correctos. El 17 de noviembre de 2026 se comprobó con Dokploy como ejemplo: una consulta autenticada de solo lectura a `GET /api/environment.one` devolvió HTTP 200 para el entorno `test`; `GET /api/project.all` también devolvió HTTP 200.

Ejemplo concreto para Dokploy con Python y `python-dotenv`, sin mostrar la clave ni la respuesta completa. Para otro servicio, adaptar el origen, la ruta y la autenticación a su API:

```python
from dotenv import dotenv_values
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen
import json

config = dotenv_values('.externals/.dokploy/.env')
url = urlsplit(config['URL'])
origin = urlunsplit((url.scheme, url.netloc, '', '', ''))
params = urlencode({'environmentId': 'ID_DEL_ENTORNO'})
request = Request(
    f'{origin}/api/environment.one?{params}',
    headers={
        'x-api-key': config['API_KEY'],
        'Accept': 'application/json',
        'User-Agent': 'FreeFrame-Dokploy-Connection-Check/1.0 (authorized administrative API client)',
    },
)
with urlopen(request, timeout=15) as response:
    environment = json.load(response)
    print('HTTP:', response.status)
    print('Entorno:', environment.get('name', '(sin nombre)'))
```

El `User-Agent` identifica el cliente administrativo; no sustituye la autenticación. La API key permanece en el archivo privado local y no debe incluirse en logs, commits ni respuestas. Sustituir `ID_DEL_ENTORNO` por el identificador que se desea consultar.

## Límites y diagnóstico

- El resultado es compatible con que el identificador del cliente influyera en Browser Integrity Check, pero no demuestra el criterio interno de Cloudflare ni garantiza que siempre funcione.
- Si persiste un 403 incluso con un `User-Agent` descriptivo, revisar el nuevo evento de seguridad. Solo si corresponde, evaluar una regla **Skip** lo más específica posible para el servicio afectado y Browser Integrity Check, conservando las demás protecciones. No se cambió ninguna regla durante esta comprobación.
- Si aparece 404, comprobar primero el origen, la ruta API y el identificador del recurso; un 404 no confirma por sí solo un problema de autenticación.
- Consultar el estado es una acción de lectura. Crear, actualizar, desplegar o eliminar servicios requiere autorización en el alcance de la solicitud y comprobar antes los datos afectados.
