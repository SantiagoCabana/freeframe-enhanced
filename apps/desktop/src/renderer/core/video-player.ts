'use strict';

type PlayerCleanup = () => void;

export type VideoPlayerFailure = {
  kind: 'network' | 'media' | 'other';
  message: string;
  fatal: boolean;
};

export type VideoPlayerOptions = {
  onReady?: () => void;
  onError?: (failure: VideoPlayerFailure) => void;
};

type HlsErrorData = {
  fatal?: boolean;
  type?: string;
  details?: string;
};

interface HlsPlayer {
  loadSource(url: string): void;
  attachMedia(video: HTMLVideoElement): void;
  on(event: string, listener: (event: string, data: HlsErrorData) => void): void;
  startLoad(): void;
  recoverMediaError(): void;
  destroy(): void;
}

interface HlsConstructor {
  new (options: { enableWorker: boolean; lowLatencyMode: boolean }): HlsPlayer;
  isSupported(): boolean;
  Events?: { ERROR?: string };
  ErrorTypes?: { NETWORK_ERROR?: string; MEDIA_ERROR?: string };
}

type HlsLoader = () => Promise<{ default: HlsConstructor }>;

async function loadBundledHls(): Promise<{ default: HlsConstructor }> {
  const vendorPath: string = '../vendor/hls.mjs';
  return import(vendorPath) as Promise<{ default: HlsConstructor }>;
}

export async function attachVideoPlayer(
  video: HTMLVideoElement,
  url: string,
  loadHls: HlsLoader = loadBundledHls,
  options: VideoPlayerOptions = {}
): Promise<PlayerCleanup> {
  let disposed = false;
  const onReady = (): void => {
    if (!disposed) options.onReady?.();
  };
  const onMediaError = (): void => {
    if (disposed) return;
    const code = video.error?.code;
    options.onError?.({
      kind: 'media',
      fatal: true,
      message: code ? `El video no pudo reproducirse (código ${code}).` : 'El video no pudo reproducirse.'
    });
  };
  video.addEventListener('loadedmetadata', onReady);
  video.addEventListener('canplay', onReady);
  video.addEventListener('error', onMediaError);

  const cleanupVideo = (): void => {
    disposed = true;
    video.removeEventListener('loadedmetadata', onReady);
    video.removeEventListener('canplay', onReady);
    video.removeEventListener('error', onMediaError);
  };

  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = url;
    return () => {
      cleanupVideo();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }

  let module: { default: HlsConstructor };
  try {
    module = await loadHls();
  } catch (error) {
    cleanupVideo();
    throw error;
  }
  const Hls = module.default;
  if (!Hls.isSupported()) {
    cleanupVideo();
    throw new Error('Este equipo no admite reproducción HLS.');
  }

  // Sin worker a proposito. El worker parecia buena idea para sacar el demux
  // del hilo principal, pero anade transferencia de buffers entre hilos: mas
  // codigo nativo en juego justo donde se investigan fallos de acceso a
  // memoria. La reproduccion aqui es de un solo video a la vez y no necesita
  // ese margen.
  const player = new Hls({ enableWorker: false, lowLatencyMode: false });
  let networkRecoveries = 0;
  let mediaRecoveries = 0;
  const errorEvent = Hls.Events?.ERROR || 'hlsError';
  player.on(errorEvent, (_event, data) => {
    if (disposed || !data?.fatal) return;
    const networkType = Hls.ErrorTypes?.NETWORK_ERROR || 'networkError';
    const mediaType = Hls.ErrorTypes?.MEDIA_ERROR || 'mediaError';
    if (data.type === networkType && networkRecoveries < 1) {
      networkRecoveries += 1;
      player.startLoad();
      return;
    }
    if (data.type === mediaType && mediaRecoveries < 1) {
      mediaRecoveries += 1;
      player.recoverMediaError();
      return;
    }
    const kind = data.type === networkType ? 'network' : data.type === mediaType ? 'media' : 'other';
    const detail = data.details ? ` (${data.details})` : '';
    options.onError?.({
      kind,
      fatal: true,
      message: `${kind === 'network' ? 'No se pudo descargar el video' : kind === 'media' ? 'No se pudo decodificar el video' : 'Falló la reproducción'}${detail}.`
    });
  });
  player.loadSource(url);
  player.attachMedia(video);
  return () => {
    cleanupVideo();
    player.destroy();
  };
}
