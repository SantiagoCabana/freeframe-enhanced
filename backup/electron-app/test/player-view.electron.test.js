'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const { app, BrowserWindow } = require('electron');

app.commandLine.appendSwitch('headless');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('no-sandbox');

const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freeframe-hls-view-'));
const manifestPath = path.join(fixtureDir, 'master.m3u8');
execFileSync('ffmpeg', [
  '-hide_banner', '-loglevel', 'error', '-y',
  '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25', '-t', '2',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
  '-g', '25', '-sc_threshold', '0', '-f', 'hls', '-hls_time', '1', manifestPath
]);

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  /**
   * Redimensiona esperando a que el viewport real cambie.
   *
   * `setSize` depende del gestor de ventanas y con la ventana oculta puede
   * ignorarse: la prueba fallaba de forma intermitente midiendo todavia el
   * tamano anterior. Se fija el area de contenido y se reintenta hasta que la
   * pagina confirma la medida, en vez de confiar en una espera fija.
   *
   * La comprobacion es de igualdad y no de minimo: aceptando "al menos lo
   * pedido" una reduccion daba por buena la medida anterior, que siempre es
   * mayor, y el bloque siguiente media con el tamano equivocado.
   */
  const resize = async (width, height) => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      window.setContentSize(width, height);
      await new Promise((resolve) => setTimeout(resolve, 60));
      const viewport = await window.webContents.executeJavaScript('[innerWidth, innerHeight]');
      if (Math.abs(viewport[0] - width) <= 2 && Math.abs(viewport[1] - height) <= 2) return viewport;
    }
    return window.webContents.executeJavaScript('[innerWidth, innerHeight]');
  };

  try {
    await window.loadFile(path.join(__dirname, '../dist/renderer/index.html'));
    // La pagina se carga sin el puente del preload, asi que `app.js` falla al
    // arrancar y la red de seguridad pinta su pantalla de recuperacion. Es el
    // comportamiento correcto, pero taparia las medidas de esta prueba: se
    // retira una vez y no vuelve, porque el aviso solo se muestra la primera
    // vez. Cada bloque monta despues el puente falso que necesita.
    await window.webContents.executeJavaScript(
      `(() => { const node = document.getElementById('ui-recovery-overlay'); if (node) node.remove(); return true; })()`);
    const themeResult = await window.webContents.executeJavaScript(`(async () => {
      window.api = window.api || {};
      let storedTheme = 'system';
      window.api.preferences = {
        async get() { return { ok: true, data: storedTheme }; },
        async set(_key, value) { storedTheme = value; return { ok: true, data: value }; }
      };
      const theme = await import('./app/theme.js');
      await theme.init();
      const html = document.documentElement;
      const migratedTheme = html.dataset.theme;
      const migratedPreference = storedTheme;
      theme.chooseTheme('dark');
      const darkBackground = getComputedStyle(document.body).backgroundColor;
      const darkTheme = html.dataset.theme;
      theme.chooseTheme('light');
      return {
        darkTheme,
        darkBackground,
        migratedTheme,
        migratedPreference,
        lightTheme: html.dataset.theme,
        activeChoice: html.dataset.themeChoice
      };
    })()`);
    assert.strictEqual(themeResult.migratedTheme, 'light', 'una preferencia Sistema antigua migra visualmente a Claro');
    assert.strictEqual(themeResult.migratedPreference, 'light', 'la migración persiste Claro como nueva preferencia');
    assert.strictEqual(themeResult.darkTheme, 'dark', 'el selector aplica el tema oscuro');
    assert.strictEqual(themeResult.lightTheme, 'light', 'el selector vuelve al tema claro');
    assert.strictEqual(themeResult.activeChoice, 'light', 'el selector conserva la opción elegida');
    assert.notStrictEqual(themeResult.darkBackground, 'rgb(244, 246, 248)', 'el modo oscuro cambia el fondo real');
    const result = await window.webContents.executeJavaScript(`(() => {
      const panel = document.querySelector('#panel-remote');
      const main = document.querySelector('#remote-main');
      const detail = document.querySelector('#remote-detail');
      panel.hidden = false;
      panel.classList.add('is-active');
      document.querySelector('#remote-workspace').hidden = false;
      main.hidden = false;
      document.querySelector('#remote-grid').hidden = true;
      detail.hidden = false;
      const facts = Array.from({ length: 60 }, (_, index) => '<div class="video-file-fact"><dt>Campo</dt><dd>Valor ' + index + '</dd></div>').join('');
       detail.innerHTML = '<div class="detail-scroll"><div class="detail-content"><div class="detail-media-stage"><div class="detail-cover"><video controls></video></div></div><div class="detail-information"><section class="video-details-block"><h2>Detalles del video</h2><dl class="video-file-facts">' + facts + '</dl></section></div></div></div><aside class="detail-rail"><section class="detail-share"><div class="detail-share-heading"><h3 class="detail-section-title">Enlace para compartir</h3></div><form class="detail-share-form"><div class="detail-share-controls"><label class="share-field"><span>Permiso</span><select><option>Solo ver</option></select></label><label class="share-field"><span>Visibilidad</span><select><option>Público</option></select></label></div><div class="detail-share-options"><label class="detail-share-toggle"><span class="detail-share-toggle-label">Permitir descarga</span><input type="checkbox" checked><span class="detail-share-switch"></span></label><label class="detail-share-toggle"><span class="detail-share-toggle-label">Mostrar versiones</span><input type="checkbox"><span class="detail-share-switch"></span></label></div></form></section></aside>';
      const scroll = detail.querySelector('.detail-scroll');
      scroll.scrollTop = 0;
      const cover = detail.querySelector('.detail-cover');
      const video = cover.querySelector('video');
      const box = cover.getBoundingClientRect();
      const videoBox = video.getBoundingClientRect();
      const scrollBox = scroll.getBoundingClientRect();
      const railBox = detail.querySelector('.detail-rail').getBoundingClientRect();
      const detailBox = detail.getBoundingClientRect();
      const style = getComputedStyle(cover);
      return {
        width: box.width,
        height: box.height,
        videoWidth: videoBox.width,
        videoHeight: videoBox.height,
        aspectRatio: style.aspectRatio,
        scrollTop: scroll.scrollTop,
        scrollHeight: scroll.scrollHeight,
        clientHeight: scroll.clientHeight,
        coverTop: box.top,
        contentTop: scrollBox.top,
        scrollRight: scrollBox.right,
        railLeft: railBox.left,
        railWidth: railBox.width,
        railBottom: railBox.bottom,
        detailBottom: detailBox.bottom,
        fieldColumns: getComputedStyle(detail.querySelector('.detail-share-controls')).gridTemplateColumns.split(' ').length,
        switchWidth: detail.querySelector('.detail-share-switch').getBoundingClientRect().width
      };
    })()`);
    assert(result.width >= 500, `el reproductor debe tener ancho útil, recibió ${result.width}`);
    assert(result.height >= 180, `el reproductor no debe colapsar, recibió ${result.height}`);
    assert(Math.abs((result.width / result.height) - (16 / 9)) < 0.05,
      `el reproductor debe conservar 16:9, recibió ${result.width}x${result.height}`);
    assert(Math.abs(result.videoWidth - result.width) <= 2, 'el video ocupa todo el interior del marco');
    assert(Math.abs(result.videoHeight - result.height) <= 2, 'el video ocupa toda la altura interior del marco');
    assert.strictEqual(result.scrollTop, 0, 'la vista comienza en la parte superior');
    assert(result.scrollHeight > result.clientHeight, 'los detalles largos generan desplazamiento');
    assert(Math.abs(result.coverTop - result.contentTop) <= 2, 'el reproductor comienza visible arriba');
    assert(Math.abs(result.scrollRight - result.railLeft) <= 1,
      'el scrollbar queda pegado al lado izquierdo del panel en ventana normal');
    assert(Math.abs(result.railBottom - result.detailBottom) <= 5,
      `el fondo del panel derecho llega hasta el final de la vista (${result.railBottom}/${result.detailBottom})`);
    assert.strictEqual(result.fieldColumns, 1, 'cada campo del enlace ocupa su propia línea');
    assert(result.switchWidth >= 32, 'las opciones usan interruptores visibles y accesibles');
    const scrolled = await window.webContents.executeJavaScript(`(() => {
      const content = document.querySelector('.detail-scroll');
      const cover = document.querySelector('.detail-cover');
      const initialHeight = cover.getBoundingClientRect().height;
      content.scrollTop = content.scrollHeight;
      return { initialHeight, finalHeight: cover.getBoundingClientRect().height, scrollTop: content.scrollTop };
    })()`);
    assert(scrolled.scrollTop > 0, 'los detalles inferiores son alcanzables mediante scroll');
    assert(Math.abs(scrolled.initialHeight - scrolled.finalHeight) <= 1,
      'desplazarse por los detalles no encoge el reproductor');
    await resize(1600, 1000);
    const maximized = await window.webContents.executeJavaScript(`(() => {
      const detail = document.querySelector('#remote-detail').getBoundingClientRect();
      const scroll = document.querySelector('.detail-scroll').getBoundingClientRect();
      const rail = document.querySelector('.detail-rail').getBoundingClientRect();
      return { scrollRight: scroll.right, railLeft: rail.left, railWidth: rail.width,
        railBottom: rail.bottom, detailBottom: detail.bottom };
    })()`);
    assert(maximized.railWidth > result.railWidth,
      'el panel derecho se amplía al maximizar la ventana');
    assert(Math.abs(maximized.scrollRight - maximized.railLeft) <= 1,
      'el scrollbar sigue pegado al lado izquierdo del panel maximizado');
    assert(Math.abs(maximized.railBottom - maximized.detailBottom) <= 5,
      `el panel maximizado conserva la altura visual completa (${maximized.railBottom}/${maximized.detailBottom})`);
    const playback = await window.webContents.executeJavaScript(`(async () => {
      const video = document.querySelector('.detail-cover video');
      video.muted = true;
      const { attachVideoPlayer } = await import('./core/video-player.js');
      let failure = '';
      const cleanup = await attachVideoPlayer(video, ${JSON.stringify(pathToFileURL(manifestPath).href)}, undefined, {
        onError: (error) => { failure = error.message; }
      });
      const state = await new Promise((resolve) => {
        const finish = () => resolve({ readyState: video.readyState, width: video.videoWidth, height: video.videoHeight, failure });
        video.addEventListener('canplay', finish, { once: true });
        video.addEventListener('error', finish, { once: true });
        setTimeout(finish, 8000);
      });
      cleanup();
      return state;
    })()`);
    assert(playback.readyState >= 2, `el HLS real debe cargar datos; estado=${playback.readyState}, error=${playback.failure}`);
    assert.strictEqual(playback.width, 640, 'el HLS real conserva el ancho del video de prueba');
    assert.strictEqual(playback.height, 360, 'el HLS real conserva la altura del video de prueba');
    const activityPanel = await window.webContents.executeJavaScript(`(() => {
      const panel = document.querySelector('#activity-panel');
      const list = document.querySelector('#activity-list');
      panel.hidden = false;
      list.hidden = false;
      list.innerHTML = '<article class="activity-job"><strong>Video de prueba</strong></article>'.repeat(25);
      const box = panel.getBoundingClientRect();
      const rows = [...list.querySelectorAll('.activity-job')].map((row) => row.getBoundingClientRect());
      return {
        right: window.innerWidth - box.right,
        bottom: window.innerHeight - box.bottom,
        height: box.height,
        visible: box.width > 0 && box.height > 0,
        scrollable: list.scrollHeight > list.clientHeight,
        rowsSeparated: rows.every((row, index) => index === 0 || row.top >= rows[index - 1].bottom - 0.5),
        shortestRow: Math.min(...rows.map((row) => row.height)),
        insideViewport: box.top >= 0 && box.bottom <= innerHeight
      };
    })()`);
    assert.strictEqual(activityPanel.visible, true, 'el panel global de actividad es visible al expandirse');
    assert(activityPanel.right >= 18 && activityPanel.right <= 26,
      `el panel flota separado del lado derecho, recibió ${activityPanel.right}px`);
    assert(activityPanel.bottom >= 14 && activityPanel.bottom <= 22,
      `el panel flota separado del borde inferior, recibió ${activityPanel.bottom}px`);
    assert(activityPanel.height > 46, 'el panel expandido muestra la lista de trabajos');
    assert(activityPanel.scrollable, 'una cola larga usa scroll propio');
    assert(activityPanel.rowsSeparated && activityPanel.shortestRow >= 58,
      'los videos mantienen filas ordenadas sin comprimirse ni superponerse');
    assert(activityPanel.insideViewport, 'la cola expandida permanece dentro de la ventana');
    await resize(1600, 1000);
    const resizedViewport = await window.webContents.executeJavaScript('[innerWidth, innerHeight]');
    assert(resizedViewport[0] >= 1500 && resizedViewport[1] >= 850,
      `Electron aplica el viewport grande solicitado: ${JSON.stringify(resizedViewport)}`);
    const maximizedQueue = await window.webContents.executeJavaScript(`(() => {
      const panel = document.querySelector('#activity-panel').getBoundingClientRect();
      const list = document.querySelector('#activity-list');
      const rows = [...list.querySelectorAll('.activity-job')].map((row) => row.getBoundingClientRect());
      return {
        insideViewport: panel.top >= 0 && panel.bottom <= innerHeight,
        scrollable: list.scrollHeight > list.clientHeight,
        rowsSeparated: rows.every((row, index) => index === 0 || row.top >= rows[index - 1].bottom - 0.5),
        shortestRow: Math.min(...rows.map((row) => row.height))
      };
    })()`);
    assert(maximizedQueue.insideViewport && maximizedQueue.scrollable,
      'la cola maximizada conserva límites y scroll con suficientes elementos');
    assert(maximizedQueue.rowsSeparated && maximizedQueue.shortestRow >= 58,
      'la vista maximizada tampoco comprime ni superpone los videos');
    await resize(1200, 800);
    const longViews = await window.webContents.executeJavaScript(`(() => {
      const remote = document.querySelector('#panel-remote');
      const convert = document.querySelector('#panel-convert');
      const grid = document.querySelector('#remote-grid');
      const files = document.querySelector('#file-list-container');
      document.querySelector('#remote-detail').hidden = true;
      grid.hidden = false;
      grid.classList.add('is-list');
      grid.innerHTML = Array.from({ length: 60 }, (_, index) =>
        '<article class="entry entry-video"><button class="entry-open"><div class="entry-cover"></div></button><div class="entry-info"><span class="entry-name">Video ' + index + '</span></div></article>').join('');
      files.innerHTML = Array.from({ length: 60 }, (_, index) =>
        '<article class="file-item"><div class="file-item-head"><span class="file-name">Archivo ' + index + '</span><span class="file-status">Pendiente</span></div></article>').join('');
      const inspect = (panel, viewport, itemSelector) => {
        for (const node of document.querySelectorAll('.tab-panel')) {
          node.hidden = node !== panel;
          node.classList.toggle('is-active', node === panel);
        }
        const area = viewport.getBoundingClientRect();
        const rows = [...viewport.querySelectorAll(itemSelector)].map((item) => item.getBoundingClientRect());
        const separated = getComputedStyle(viewport).display === 'grid'
          ? rows.every((row, index) => index === 0 || row.left > rows[index - 1].left + 0.5 || row.top >= rows[index - 1].bottom - 0.5)
          : rows.every((row, index) => index === 0 || row.top >= rows[index - 1].bottom - 0.5);
        return {
          panelInside: panel.getBoundingClientRect().bottom <= innerHeight,
          scrollable: viewport.scrollHeight > viewport.clientHeight,
          viewportHeight: area.height,
          separated,
          shortest: Math.min(...rows.map((row) => row.height)),
          firstCoverWidth: viewport.querySelector('.entry-cover')?.getBoundingClientRect().width || 0,
          firstCoverHeight: viewport.querySelector('.entry-cover')?.getBoundingClientRect().height || 0
        };
      };
      return {
        remote: inspect(remote, grid, '.entry'),
        convert: inspect(convert, files, '.file-item')
      };
    })()`);
    for (const [view, metrics] of Object.entries(longViews)) {
      assert(metrics.panelInside && metrics.scrollable && metrics.viewportHeight > 160,
        view + ' mantiene un viewport útil con scroll para listas extensas: ' + JSON.stringify(metrics));
      assert(metrics.separated && metrics.shortest > 20,
        view + ' conserva tarjetas separadas sin comprimirlas ni superponerlas: ' + JSON.stringify(metrics));
    }
    assert(longViews.remote.shortest >= 78
      && Math.abs(longViews.remote.firstCoverWidth - 136) < 1
      && Math.abs((longViews.remote.firstCoverWidth / longViews.remote.firstCoverHeight) - (16 / 9)) < 0.02,
    `la lista remota conserva su fila natural y portada 16:9: ${JSON.stringify(longViews.remote)}`);
    const fullViewport = await window.webContents.executeJavaScript(`(() => {
      const remote = document.querySelector('#panel-remote');
      for (const node of document.querySelectorAll('.tab-panel')) {
        node.hidden = node !== remote;
        node.classList.toggle('is-active', node === remote);
      }
      const body = document.body.getBoundingClientRect();
      const container = document.querySelector('.container').getBoundingClientRect();
      const rows = [...document.querySelectorAll('#remote-grid .entry')].map((node) => node.getBoundingClientRect());
      return {
        viewport: [innerWidth, innerHeight],
        body: [body.left, body.top, body.right, body.bottom],
        container: [container.left, container.top, container.right, container.bottom],
        heights: rows.map((row) => row.height),
        listScrollable: document.querySelector('#remote-grid').scrollHeight > document.querySelector('#remote-grid').clientHeight
      };
    })()`);
    const [viewportWidth, viewportHeight] = fullViewport.viewport.map(Math.round);
    assert.deepStrictEqual(fullViewport.body.map(Math.round), [0, 0, viewportWidth, viewportHeight],
      'el documento ocupa el viewport completo');
    assert.deepStrictEqual(fullViewport.container.map(Math.round), [0, 0, viewportWidth, viewportHeight],
      'el contenedor principal no conserva separación exterior');
    assert(fullViewport.listScrollable && fullViewport.heights.every((height) => height >= 68),
      `sesenta videos en lista conservan su altura y usan scroll interno: ${JSON.stringify(fullViewport)}`);
    await window.webContents.executeJavaScript(`(() => {
      const style = document.createElement('style');
      style.id = 'grid-normal-size-fixture';
      style.textContent = '.browser-grid:not(.is-list){grid-template-columns:repeat(auto-fill,270px);gap:14px;justify-content:center}';
      document.head.appendChild(style);
    })()`);
    const stableGrid = await window.webContents.executeJavaScript(`(() => {
      const grid = document.querySelector('#remote-grid');
      const sidebar = document.querySelector('#remote-sidebar');
      grid.classList.remove('is-list');
      grid.innerHTML = Array.from({ length: 12 }, (_, index) =>
        '<article class="entry entry-video"><button class="entry-open"><div class="entry-cover"></div></button><div class="entry-info"><span class="entry-name">Video ' + index + '</span></div></article>').join('');
      const inspect = () => {
        const cards = [...grid.querySelectorAll('.entry')].map((node) => node.getBoundingClientRect());
        const firstTop = cards[0].top;
        const firstRow = cards.filter((card) => Math.abs(card.top - firstTop) < 1);
        const gridBox = grid.getBoundingClientRect();
        const contentLeft = gridBox.left + grid.clientLeft;
        const contentRight = contentLeft + grid.clientWidth;
        return {
          viewport: [innerWidth, innerHeight],
          largeLayout: matchMedia('(min-width: 1500px) and (min-height: 850px)').matches,
          width: cards[0].width,
          columns: firstRow.length,
          gap: firstRow.length > 1 ? firstRow[1].left - firstRow[0].right : null,
          leftMargin: firstRow[0].left - contentLeft,
          rightMargin: contentRight - firstRow[firstRow.length - 1].right
        };
      };
      sidebar.hidden = false;
      const expanded = inspect();
      sidebar.hidden = true;
      const collapsed = inspect();
      return { expanded, collapsed };
    })()`);
    assert(Math.abs(stableGrid.expanded.width - 270) < 1
      && Math.abs(stableGrid.collapsed.width - stableGrid.expanded.width) < 1,
    `las tarjetas conservan 270px con la barra abierta o cerrada: ${JSON.stringify(stableGrid)}`);
    assert(stableGrid.collapsed.columns > stableGrid.expanded.columns,
      `el ancho liberado permite más columnas sin agrandarlas: ${JSON.stringify(stableGrid)}`);
    for (const [state, metrics] of Object.entries(stableGrid)) {
      assert(Math.abs(metrics.gap - 14) < 1 && metrics.leftMargin <= 5 && metrics.rightMargin >= metrics.leftMargin,
        `la cuadrícula normal usa 14px, se pega a la izquierda y deja el residuo al final con la barra ${state}: ${JSON.stringify(metrics)}`);
    }
    await window.webContents.executeJavaScript("document.querySelector('#grid-normal-size-fixture').remove()");
    await resize(1600, 1000);
    const gridViewport = await window.webContents.executeJavaScript('[innerWidth, innerHeight]');
    assert(gridViewport[0] >= 1500 && gridViewport[1] >= 850,
      `Electron aplica el viewport grande a la cuadrícula: ${JSON.stringify(gridViewport)}`);
    const maximizedGrid = await window.webContents.executeJavaScript(`(() => {
      const grid = document.querySelector('#remote-grid');
      const sidebar = document.querySelector('#remote-sidebar');
      const inspect = () => {
        const cards = [...grid.querySelectorAll('.entry')].map((node) => node.getBoundingClientRect());
        const firstRow = cards.filter((card) => Math.abs(card.top - cards[0].top) < 1);
        const gridBox = grid.getBoundingClientRect();
        const contentLeft = gridBox.left + grid.clientLeft;
        const contentRight = contentLeft + grid.clientWidth;
        return {
          viewport: [innerWidth, innerHeight],
          largeLayout: matchMedia('(min-width: 1500px) and (min-height: 850px)').matches,
          width: cards[0].width,
          columns: firstRow.length,
          gap: firstRow[1].left - firstRow[0].right,
          leftMargin: firstRow[0].left - contentLeft,
          rightMargin: contentRight - firstRow[firstRow.length - 1].right,
          usedRatio: (firstRow[firstRow.length - 1].right - firstRow[0].left) / grid.clientWidth,
          horizontalOverflow: grid.scrollWidth > grid.clientWidth
        };
      };
      sidebar.hidden = false;
      const expanded = inspect();
      sidebar.hidden = true;
      const collapsed = inspect();
      return { expanded, collapsed };
    })()`);
    for (const [state, metrics] of Object.entries(maximizedGrid)) {
      assert(Math.abs(metrics.width - 285) < 1 && metrics.gap >= 21
        && metrics.gap <= 26 && metrics.leftMargin <= 5 && metrics.rightMargin >= metrics.leftMargin
        && !metrics.horizontalOverflow,
      `la cuadrícula maximizada se pega a la izquierda y deja el residuo al final con la barra ${state}: ${JSON.stringify(metrics)}`);
    }
    const responsiveGrids = [];
    for (const [width, height] of [[1366, 768], [1536, 864], [1920, 1080], [2560, 1440]]) {
      await resize(width, height);
      responsiveGrids.push(await window.webContents.executeJavaScript(`(() => {
        const grid = document.querySelector('#remote-grid');
        const sidebar = document.querySelector('#remote-sidebar');
        const inspect = () => {
          const cards = [...grid.querySelectorAll('.entry')].map((node) => node.getBoundingClientRect());
          const row = cards.filter((card) => Math.abs(card.top - cards[0].top) < 1);
          const width = cards[0].width;
          const gap = row.length > 1 ? row[1].left - row[0].right : 0;
          return { width, gap, columns: row.length, overflow: grid.scrollWidth > grid.clientWidth };
        };
        sidebar.hidden = false;
        const expanded = inspect();
        sidebar.hidden = true;
        const collapsed = inspect();
        return { viewport: [innerWidth, innerHeight], expanded, collapsed };
      })()`));
    }
    for (const sample of responsiveGrids) {
      const large = sample.viewport[0] >= 1500 && sample.viewport[1] >= 850;
      for (const state of ['expanded', 'collapsed']) {
        const metrics = sample[state];
        assert(!metrics.overflow && metrics.columns >= 1,
          `la cuadrícula no desborda en ${sample.viewport.join('x')} (${state}): ${JSON.stringify(sample)}`);
        if (large) {
          const expectedWidth = sample.viewport[0] >= 2300 && sample.viewport[1] >= 1000
            ? 300 : sample.viewport[0] >= 1800 ? 290 : 285;
          assert(Math.abs(metrics.width - expectedWidth) < 1 && metrics.gap >= 21 && metrics.gap <= 26,
            `la cuadrícula grande mantiene proporciones moderadas en ${sample.viewport.join('x')} (${state}): ${JSON.stringify(metrics)}`);
        } else {
          assert(Math.abs(metrics.width - 270) < 1 && (metrics.columns < 2 || Math.abs(metrics.gap - 14) < 1),
            `la cuadrícula normal conserva 270px/14px en ${sample.viewport.join('x')} (${state}): ${JSON.stringify(metrics)}`);
        }
      }
    }
    await resize(1200, 800);
    const uploadHintGeometry = await window.webContents.executeJavaScript(`(() => {
      const frame = document.querySelector('.library-content-frame');
      const grid = document.querySelector('#remote-grid');
      const sidebar = document.querySelector('#remote-sidebar');
      const hint = document.querySelector('#remote-upload-hint');
      const inspect = () => {
        hint.hidden = false;
        const frameBox = frame.getBoundingClientRect();
        const hintBox = hint.getBoundingClientRect();
        const gridBox = grid.getBoundingClientRect();
        return {
          frameWidth: frameBox.width,
          hintWidth: hintBox.width,
          rightGap: frameBox.right - hintBox.right,
          leftGap: hintBox.left - frameBox.left,
          gridWidth: gridBox.width,
          belowGrid: hintBox.top >= gridBox.bottom,
          bottomGap: frameBox.bottom - hintBox.bottom,
          horizontalOverflow: frame.scrollWidth > frame.clientWidth
        };
      };
      sidebar.hidden = false;
      grid.classList.remove('is-list');
      const expandedGrid = inspect();
      grid.classList.add('is-list');
      const expandedList = inspect();
      sidebar.hidden = true;
      grid.classList.remove('is-list');
      const collapsedGrid = inspect();
      grid.classList.add('is-list');
      const collapsedList = inspect();
      grid.classList.remove('is-list');
      hint.hidden = true;
      return { expandedGrid, expandedList, collapsedGrid, collapsedList };
    })()`);
    for (const [state, metrics] of Object.entries(uploadHintGeometry)) {
      assert(Math.abs(metrics.hintWidth - metrics.frameWidth) <= 1
        && Math.abs(metrics.leftGap) <= 1 && Math.abs(metrics.rightGap) <= 1,
      `la franja ocupa todo el contenido con la barra ${state}: ${JSON.stringify(metrics)}`);
      assert(!metrics.horizontalOverflow && Math.abs(metrics.gridWidth - metrics.frameWidth) <= 1,
        `la franja no altera el viewport ni genera scroll horizontal con la barra ${state}`);
      assert(metrics.belowGrid && Math.abs(metrics.bottomGap) <= 1,
        `la franja permanece al pie, después de la cuadrícula, con la barra ${state}: ${JSON.stringify(metrics)}`);
    }
    assert(uploadHintGeometry.collapsedGrid.hintWidth > uploadHintGeometry.expandedGrid.hintWidth
      && uploadHintGeometry.collapsedList.hintWidth > uploadHintGeometry.expandedList.hintWidth,
      'la franja aprovecha inmediatamente el ancho liberado al contraer la barra lateral');
    const dropGeometry = await window.webContents.executeJavaScript(`(() => {
      const sidebar = document.querySelector('#remote-sidebar');
      const main = document.querySelector('#remote-main');
      const overlay = document.querySelector('#remote-drop-overlay');
      sidebar.hidden = false;
      overlay.hidden = false;
      const side = sidebar.getBoundingClientRect();
      const content = main.getBoundingClientRect();
      const drop = overlay.getBoundingClientRect();
      overlay.hidden = true;
      return {
        sidebarVisible: side.width > 200,
        startsAfterSidebar: drop.left >= side.right,
        insideMain: drop.left >= content.left && drop.right <= content.right
          && drop.top >= content.top && drop.bottom <= content.bottom
      };
    })()`);
    assert(dropGeometry.sidebarVisible && dropGeometry.startsAfterSidebar && dropGeometry.insideMain,
      'el arrastre externo cubre solo el contenido y deja visible la barra lateral');
    const treeGeometry = await window.webContents.executeJavaScript(`(() => {
      const tree = document.querySelector('#remote-tree');
      tree.innerHTML = '';
      const makeRow = (depth, favorite = false) => {
        const row = document.createElement('div');
        row.className = 'tree-row';
        row.style.setProperty('--tree-depth', String(depth));
        row.innerHTML = '<button class="tree-twisty"></button><button class="tree-label"><span class="tree-text">Nivel ' + depth + '</span></button><span class="tree-row-action' + (favorite ? ' is-favorite' : '') + '">' + (favorite ? '<span class="tree-star">★</span>' : '') + '<button class="tree-create-btn">+</button></span>';
        tree.appendChild(row);
        return row;
      };
      const root = makeRow(0);
      const nested = makeRow(3);
      const favorite = makeRow(0, true);
      const rootLeft = root.querySelector('.tree-twisty').getBoundingClientRect().left;
      const nestedLeft = nested.querySelector('.tree-twisty').getBoundingClientRect().left;
      const action = favorite.querySelector('.tree-row-action').getBoundingClientRect();
      const star = favorite.querySelector('.tree-star').getBoundingClientRect();
      const plus = favorite.querySelector('.tree-create-btn').getBoundingClientRect();
      const separator = getComputedStyle(nested, '::after');
      return {
        indent: nestedLeft - rootLeft,
        plusOpacity: getComputedStyle(favorite.querySelector('.tree-create-btn')).opacity,
        actionWidth: action.width,
        starLeft: star.left,
        plusLeft: plus.left,
        separatorHeight: separator.height,
        separatorColor: separator.backgroundColor
      };
    })()`);
    assert(treeGeometry.indent >= 40, 'las subcarpetas acumulan una sangría visible por nivel');
    assert.strictEqual(treeGeometry.plusOpacity, '0', 'el botón + queda oculto sin interacción');
    assert(treeGeometry.actionWidth >= 28 && Math.abs(treeGeometry.starLeft - treeGeometry.plusLeft) <= 1,
      'la estrella y el botón + comparten exactamente el mismo espacio reservado');
    assert.strictEqual(treeGeometry.separatorHeight, '1px', 'cada fila conserva un separador sin añadir espacio');
    assert.notStrictEqual(treeGeometry.separatorColor, 'rgba(0, 0, 0, 0)', 'el separador de carpetas es visible');
    const exclusiveDropdowns = await window.webContents.executeJavaScript(`(async () => {
      const dropdowns = await import('./core/dropdowns.js?exclusive=' + Date.now());
      const nodes = ['tools-menu', 'ff-account-menu', 'global-search-results'].map((id) => document.querySelector('#' + id));
      const floating = document.createElement('div');
      floating.id = 'exclusive-floating';
      floating.hidden = true;
      document.body.appendChild(floating);
      nodes.push(floating);
      const keys = ['test-tools', 'test-account', 'test-search', 'test-floating'];
      const unregister = keys.map((key, index) => dropdowns.registerDropdown(key, () => { nodes[index].hidden = true; }));
      const counts = [];
      keys.forEach((key, index) => {
        dropdowns.openDropdown(key);
        nodes[index].hidden = false;
        counts.push(nodes.filter((node) => !node.hidden).length);
      });
      dropdowns.closeAllDropdowns('navigation');
      const closed = nodes.every((node) => node.hidden);
      unregister.forEach((dispose) => dispose());
      floating.remove();
      return { counts, closed };
    })()`);
    assert(exclusiveDropdowns.counts.every((count) => count === 1),
      'al abrir Herramientas, cuenta, búsqueda o tres puntos solo queda un desplegable visible');
    assert(exclusiveDropdowns.closed, 'la navegación cierra cualquier desplegable activo');
    const stableQueueControls = await window.webContents.executeJavaScript(`(async () => {
      const callbacks = [];
      const calls = { pause: 0, cancel: 0 };
      let snapshots = [{
        id: 'stable-job', label: 'Video estable.mp4', filePath: '/tmp/estable.mp4', videoId: null,
        options: { projectId: 'project-1', folderId: 'folder-1' }, phase: 'queued',
        percent: null, etaSec: null, error: null, upload: null,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
      }];
      window.api.convert = { onJobs() { return () => {}; }, async jobs() { return []; }, async cancel() { return true; }, async cancelAll() { return 0; } };
      window.api.freeframe = Object.assign({}, window.api.freeframe, {
        onDownloadChanged() { return () => {}; },
        async downloadState() { return { ok: true, data: [] }; },
        async downloadCancel() { return { ok: true, data: true }; },
        async downloadCancelAll() { return { ok: true, data: 0 }; }
      });
      window.api.publications = {
        onJobs(callback) { callbacks.push(callback); return () => {}; },
        async jobs() { return snapshots; }, async enqueue() { return snapshots; },
        async cancel() { calls.cancel += 1; return { cancelled: true }; },
        async cancelAll() { return { cancelled: 0 }; }, async resumeAll() { return { resumed: 0 }; },
        async pause(_id, paused) { calls.pause += 1; return { paused }; }, async clear() { return { cleared: 0 }; }
      };
      const module = await import('./features/activity/activity-panel.js?stable=' + Date.now());
      module.init();
      document.querySelector('#activity-toggle').click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const before = document.querySelector('[data-job-id="stable-job"] [data-activity-action="pause"]');
      for (let percent = 1; percent <= 20; percent += 1) {
        snapshots = [{ ...snapshots[0], phase: 'uploading', percent }];
        callbacks.forEach((callback) => callback(snapshots));
      }
      const after = document.querySelector('[data-job-id="stable-job"] [data-activity-action="pause"]');
      after.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { sameNode: before === after, pauseCalls: calls.pause, disabled: after.disabled };
    })()`);
    assert(stableQueueControls.sameNode, 'los snapshots de progreso conservan el mismo botón de la cola');
    assert.strictEqual(stableQueueControls.pauseCalls, 1, 'un click durante el progreso produce una única acción IPC');
    assert.strictEqual(stableQueueControls.disabled, false, 'el botón se recupera después de confirmar la acción');
    const compactDragGhost = await window.webContents.executeJavaScript(`(async () => {
      const panel = document.querySelector('#panel-remote');
      const card = document.createElement('article');
      card.className = 'entry entry-video';
      card.draggable = true;
      card.dataset.internalDrag = JSON.stringify({
        type: 'asset', id: 'drag-video', projectId: 'project-1', name: 'Video con un nombre muy largo.mp4'
      });
      const cover = document.createElement('div');
      cover.className = 'entry-cover';
      const image = document.createElement('img');
      image.src = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="160" height="90"%3E%3Crect width="160" height="90" fill="%232b6cb0"/%3E%3C/svg%3E';
      cover.appendChild(image);
      card.appendChild(cover);
      panel.appendChild(card);

      let captured = null;
      const transfer = {
        effectAllowed: 'none',
        setData() {},
        setDragImage(node, x, y) {
          const box = node.getBoundingClientRect();
          captured = {
            className: node.className, width: box.width, height: box.height,
            previewRatio: node.querySelector('.library-drag-ghost-preview').getBoundingClientRect().width
              / node.querySelector('.library-drag-ghost-preview').getBoundingClientRect().height,
            hasImage: Boolean(node.querySelector('img')), x, y
          };
        }
      };
      const uploads = await import('./features/freeframe/uploads.view.js');
      uploads.setCompactDragImage(card, JSON.parse(card.dataset.internalDrag), transfer);
      const existedDuringStart = Boolean(document.querySelector('.library-drag-ghost'));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const removedAfterCapture = !document.querySelector('.library-drag-ghost');
      window.dispatchEvent(new Event('dragend'));
      card.remove();
      return { captured, existedDuringStart, removedAfterCapture };
    })()`);
    assert(compactDragGhost.captured && compactDragGhost.existedDuringStart,
      'el arrastre interno entrega al navegador una miniatura propia');
    assert(compactDragGhost.captured.width <= 160 && compactDragGhost.captured.height <= 64,
      'la miniatura de arrastre es claramente menor que una tarjeta de biblioteca');
    assert(Math.abs(compactDragGhost.captured.previewRatio - (16 / 9)) < 0.08
      && compactDragGhost.captured.hasImage,
    'la miniatura conserva una portada 16:9 útil sin copiar controles ni metadatos');
    assert(compactDragGhost.captured.x === 18 && compactDragGhost.captured.y === 18
      && compactDragGhost.removedAfterCapture,
    'el punto de agarre deja visibles los destinos y el nodo temporal se elimina');
    const tabSwitch = await window.webContents.executeJavaScript(`(async () => {
      const router = await import('./app/router.js');
      router.register('convert', {});
      router.register('remote', {
        onHide() {
          document.querySelector('#remote-drop-overlay').hidden = true;
          document.querySelectorAll('.internal-drop-active, .entry-drop-active')
            .forEach((node) => node.classList.remove('internal-drop-active', 'entry-drop-active'));
        }
      });
      for (let index = 0; index < 4; index += 1) {
        router.show('convert'); router.show('remote');
      }
      const panels = ['convert', 'remote'].map((name) => {
        const node = document.querySelector('#panel-' + name);
        const box = node.getBoundingClientRect();
        return { name, hidden: node.hidden, active: node.classList.contains('is-active'),
          width: box.width, height: box.height, background: getComputedStyle(node).backgroundColor };
      });
      const activity = document.querySelector('#activity-panel').getBoundingClientRect();
      return { panels, activityWidth: activity.width, viewportWidth: innerWidth };
    })()`);
    const remotePanel = tabSwitch.panels.find((panel) => panel.name === 'remote');
    assert(remotePanel.active && !remotePanel.hidden && remotePanel.width > 500 && remotePanel.height > 300,
      'cambiar repetidamente entre Convertir y Subidas conserva una vista útil');
    assert(tabSwitch.panels.filter((panel) => panel.active && !panel.hidden).length === 1,
      'el router nunca deja varias pantallas activas superpuestas');
    assert(tabSwitch.activityWidth < tabSwitch.viewportWidth / 2,
      'el panel de actividad no puede crecer hasta cubrir la aplicación');
    const durableBatch = await window.webContents.executeJavaScript(`(async () => {
      const updates = [];
      const base = Date.now();
      const snapshots = Array.from({ length: 4 }, (_, index) => ({
        id: 'durable-' + base + '-' + index,
        label: 'video-' + (index + 1) + '.mp4',
        filePath: '/tmp/video-' + (index + 1) + '.mp4',
        videoId: null,
        options: { projectId: 'project-1', folderId: 'folder-1' },
        phase: 'queued', percent: null, etaSec: null, error: null, upload: null,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
      }));
      // Se amplia el puente existente en vez de reemplazarlo: dejar al resto
      // de la interfaz sin preferences ni convert disparaba la pantalla de
      // recuperacion a mitad de la prueba.
      window.api = window.api || {};
      window.api.publications = {
        onJobs(callback) { updates.push(callback); return () => {}; },
        async jobs() { return snapshots; },
        async enqueue(items) { return items.map((item, index) => ({ ...snapshots[index], ...item })); },
        async cancel() { return { cancelled: true }; },
        async cancelAll() { return { cancelled: 0 }; },
        async resumeAll() { return { resumed: 0 }; },
        async pause(_id, paused) { return { paused }; },
        async clear() { return { cleared: 0 }; }
      };
      const queue = await import('./core/publication-queue.js?durable=' + base);
      const tickets = queue.enqueueFiles(snapshots.map((item) => item.filePath), {
        projectId: 'project-1', folderId: 'folder-1'
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      updates.forEach((callback) => callback(snapshots));
      const beforeReload = queue.publicationJobs().map((job) => job.id);
      const restoredModule = await import('./core/publication-queue.js?restored=' + base);
      restoredModule.onPublicationQueue(() => {});
      await new Promise((resolve) => setTimeout(resolve, 10));
      return {
        ticketCount: tickets.length,
        beforeReload: beforeReload.length,
        afterReload: restoredModule.publicationJobs().length,
        destinations: restoredModule.publicationJobs().map((job) => job.options.folderId)
      };
    })()`);
    assert.strictEqual(durableBatch.ticketCount, 4, 'el lote real crea cuatro trabajos');
    assert.strictEqual(durableBatch.beforeReload, 4, 'los cuatro trabajos permanecen visibles antes del reload');
    assert.strictEqual(durableBatch.afterReload, 4, 'un renderer nuevo rehidrata los cuatro trabajos desde el coordinador');
    assert(durableBatch.destinations.every((folder) => folder === 'folder-1'),
      'la rehidratación conserva el destino de cada video');
    const transientCleanup = await window.webContents.executeJavaScript(`(async () => {
      const router = await import('./app/router.js');
      const remote = document.querySelector('#panel-remote');
      const overlay = document.querySelector('#remote-drop-overlay');
      const grid = document.querySelector('#remote-grid');
      overlay.hidden = false;
      grid.classList.add('internal-drop-active');
      router.show('convert');
      const center = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      return {
        overlayHidden: overlay.hidden,
        staleInternal: document.querySelectorAll('.internal-drop-active, .entry-drop-active').length,
        convertActive: document.querySelector('#panel-convert').classList.contains('is-active'),
        centerInsideConvert: Boolean(center && center.closest('#panel-convert')),
        remoteHidden: remote.hidden
      };
    })()`);
    assert.strictEqual(transientCleanup.overlayHidden, true,
      'cambiar de vista elimina el overlay de arrastre que podría inutilizar la aplicación');
    assert.strictEqual(transientCleanup.staleInternal, 0,
      'cambiar de vista elimina todos los destinos de arrastre temporales');
    assert(transientCleanup.convertActive && transientCleanup.remoteHidden && transientCleanup.centerInsideConvert,
      'la nueva vista permanece visible e interactiva después de limpiar overlays');
    const contextMenus = await window.webContents.executeJavaScript(`(async () => {
      const stamp = Date.now();
      const { attachContextMenu, closeFloatingMenu } = await import('./core/floating-menu.js?context=' + stamp);
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;right:0;bottom:0;width:120px;height:80px';
      document.body.appendChild(host);
      let ran = 0;
      attachContextMenu(host, () => [
        { label: 'Carpeta nueva', run: () => { ran += 1; } },
        { separator: true },
        { label: 'Mover a la papelera', danger: true, run: () => { ran += 10; } }
      ], 'electron-context');
      host.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: innerWidth - 2, clientY: innerHeight - 2
      }));
      const menu = document.querySelector('.entry-menu');
      const box = menu.getBoundingClientRect();
      const items = [...menu.querySelectorAll('[role="menuitem"]')];
      const noIcons = menu.querySelectorAll('svg').length === 0;
      items[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
      closeFloatingMenu();
      host.remove();
      return {
        labels: items.map((item) => item.textContent), noIcons, ran,
        inside: box.left >= 8 && box.top >= 8 && box.right <= innerWidth - 8 && box.bottom <= innerHeight - 8
      };
    })()`);
    assert.deepStrictEqual(contextMenus.labels, ['Carpeta nueva', 'Mover a la papelera'],
      'el menú contextual conserva grupos y acciones textuales');
    assert(contextMenus.noIcons && contextMenus.ran === 1 && contextMenus.inside,
      'el menú contextual no usa iconos, ejecuta una sola acción y permanece dentro del viewport');
    console.log(`player-view: PASS (${Math.round(result.width)}x${Math.round(result.height)}, HLS ${playback.width}x${playback.height})`);
  } finally {
    window.destroy();
    fs.rmSync(fixtureDir, { recursive: true, force: true });
    app.quit();
  }
}).catch((error) => {
  console.error(error);
  fs.rmSync(fixtureDir, { recursive: true, force: true });
  app.exit(1);
});
