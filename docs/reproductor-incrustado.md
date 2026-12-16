# Reproductor incrustado de FreeFrame

El panel Compartir permite copiar un HTML corto para reproducir un video en otra página. No usa iframe ni sustituye el reproductor existente de las clases.

## Uso en una página externa

Crea un enlace directo público sin contraseña y copia **Copiar código HTML**. El resultado tiene esta forma (las direcciones y el token son ejemplos):

```html
<video
  controls
  playsinline
  data-freeframe-stream="https://api.ejemplo.com/share/TOKEN/stream/ID_VIDEO"
></video>
<script defer src="https://freeframe.ejemplo.com/freeframe-player.js"></script>
```

Pega el fragmento en una página que permita HTML y scripts. Dale tamaño con CSS si es necesario, por ejemplo `video { max-width: 100%; }`. El script se sirve desde la instalación web de FreeFrame, incluido su `basePath` cuando corresponda. No pegues el ejemplo literal: utiliza el código generado para tu instalación.

El código usa la dirección desde la que se abre la interfaz web para cargar el script y la dirección de API configurada para solicitar el video. Si se abre FreeFrame desde `localhost`, ese script no estará disponible para otras personas: genera el código desde la dirección pública de la instalación.

Al cargar, el script busca elementos `video[data-freeframe-stream]`, solicita la fuente a la API sin credenciales y conecta el flujo al elemento. Si el navegador no reproduce HLS de forma nativa, carga `hls.js@1.7.4` desde jsDelivr. El script no prepara, sube ni modifica el video.

## Integración con aplicaciones existentes

La clase de prueba ya incorpora su propio reproductor y `hls.js`. Para esa clase se conserva su atributo `data-freeframe-share` y su lógica existente; **no se debe añadir el script de este documento al mismo elemento**, ya que ambos intentarían controlarlo.

En una página dinámica que sí utilice este script, se puede inicializar un elemento añadido después de la carga:

```js
await window.FreeFramePlayer.attach(video);
```

`attach` devuelve una promesa; resuelve con la instancia de HLS o `null` para reproducción nativa. Llamarlo de nuevo para el mismo elemento reutiliza la inicialización. `window.FreeFramePlayer.init()` busca todos los elementos marcados y se ejecuta automáticamente al cargar la página. Un fallo de inicialización rechaza la promesa y emite `freeframeerror` sobre el video; los errores fatales de HLS también emiten ese evento. El mensaje no incluye tokens.

## Requisitos y límites

- La URL del fragmento contiene el token: cualquiera que pueda ver el HTML puede usarlo mientras el enlace esté habilitado. No es un secreto ni implementa privacidad «solo incrustable».
- El enlace debe estar activo, sin contraseña y permitir acceso anónimo. Los enlaces seguros o protegidos requieren otro flujo que este script no implementa.
- La API y las respuestas de playlists y segmentos necesitan CORS apropiado para el origen de la página externa. La reproducción puede fallar por configuración del servidor, CDN o navegador.
- La política CSP de la página debe permitir el script de FreeFrame, jsDelivr cuando se necesite HLS.js, las conexiones a la API y a los orígenes de los segmentos, y la reproducción de medios. Algunas plataformas eliminan scripts o atributos; un JS externo **no garantiza** evitar bloqueos.
- El elemento permite los atributos HTML habituales como `controls`, `muted`, `loop` y `autoplay`; los navegadores pueden bloquear autoplay, especialmente con sonido. El script no proporciona todavía una configuración de reproductor administrada desde FreeFrame ni una API de seguimiento de clases.
- No se proporciona garantía de revocación inmediata de URLs temporales ya emitidas. El script y sus dependencias deben estar disponibles durante la carga.
- Esta versión necesita pruebas reales de extremo a extremo en los dominios de destino y no garantiza compatibilidad con todos los CMS o navegadores.
