/* FreeFrame player: attaches to explicitly marked video elements. */
(function () {
  'use strict'
  if (window.FreeFramePlayer) return

  var hlsPromise
  var players = new WeakMap()
  function loadHls() {
    if (window.Hls) return Promise.resolve(window.Hls)
    if (!hlsPromise) {
      hlsPromise = new Promise(function (resolve, reject) {
        var script = document.createElement('script')
        script.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.min.js'
        script.onload = function () { window.Hls ? resolve(window.Hls) : reject(new Error('HLS unavailable')) }
        script.onerror = function () { reject(new Error('HLS unavailable')) }
        document.head.appendChild(script)
      }).catch(function (error) { hlsPromise = null; throw error })
    }
    return hlsPromise
  }

  async function attach(video) {
    if (players.has(video)) return players.get(video)
    var task = (async function () {
      var endpoint = video.dataset.freeframeStream
      if (!endpoint) throw new Error('Missing FreeFrame stream URL')
      var response = await fetch(endpoint, { credentials: 'omit' })
      if (!response.ok) throw new Error('FreeFrame stream unavailable')
      var data = await response.json()
      if (!data.url) throw new Error('Missing FreeFrame media URL')
      var endpointUrl = new URL(endpoint)
      var apiPrefix = endpointUrl.pathname.split('/share/')[0]
      function resolveUrl(url) {
        return new URL(url.startsWith('/') && !url.startsWith('//') ? apiPrefix + url : url, endpointUrl).href
      }
      var source = resolveUrl(data.url)
      if (data.thumbnail_url) video.poster = resolveUrl(data.thumbnail_url)
      if (!source.includes('.m3u8') || video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = source
        return null
      }
      var Hls = await loadHls()
      if (!Hls.isSupported()) throw new Error('HLS unavailable')
      var hls = new Hls()
      hls.on(Hls.Events.ERROR, function (_event, data) {
        if (data.fatal) video.dispatchEvent(new CustomEvent('freeframeerror', { detail: { message: 'No se pudo reproducir el video.' } }))
      })
      hls.loadSource(source)
      hls.attachMedia(video)
      return hls
    })()
    players.set(video, task)
    try { return await task } catch (error) {
      players.delete(video)
      video.dispatchEvent(new CustomEvent('freeframeerror', { detail: { message: 'No se pudo cargar el video.' } }))
      throw error
    }
  }

  function init() {
    document.querySelectorAll('video[data-freeframe-stream]').forEach(function (video) {
      attach(video).catch(function () {})
    })
  }
  window.FreeFramePlayer = { attach: attach, init: init }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true })
  else init()
})()
