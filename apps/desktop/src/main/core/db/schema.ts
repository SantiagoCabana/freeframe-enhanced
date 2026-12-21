'use strict';

/**
 * Migraciones versionadas.
 *
 * REGLA: nunca editar una migracion ya publicada. Para cambiar el esquema se
 * agrega una entrada nueva al final del array. El indice del array + 1 es la
 * version; se guarda en `PRAGMA user_version`.
 */

const MIGRATIONS: readonly string[] = [
  // v1 - esquema inicial
  `
  CREATE TABLE videos (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    slug            TEXT    NOT NULL UNIQUE,
    title           TEXT    NOT NULL,
    source_path     TEXT    NOT NULL,
    source_size     INTEGER,
    duration_sec    REAL,
    width           INTEGER,
    height          INTEGER,
    fps             REAL,
    video_codec     TEXT,
    audio_codec     TEXT,
    gop_seconds     REAL,
    output_dir      TEXT    NOT NULL,
    master_playlist TEXT,
    output_size     INTEGER,
    used_copy       INTEGER NOT NULL DEFAULT 0,
    status          TEXT    NOT NULL DEFAULT 'pending',
    error           TEXT,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    finished_at     TEXT
  );

  CREATE INDEX idx_videos_created ON videos (created_at DESC);
  CREATE INDEX idx_videos_status  ON videos (status);

  CREATE TABLE renditions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id      INTEGER NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
    name          TEXT    NOT NULL,
    width         INTEGER NOT NULL,
    height        INTEGER NOT NULL,
    video_kbps    INTEGER,
    audio_kbps    INTEGER,
    playlist_path TEXT,
    size_bytes    INTEGER,
    UNIQUE (video_id, name)
  );

  CREATE INDEX idx_renditions_video ON renditions (video_id);

  -- Se crea vacia a proposito: enganche listo para el cliente de subida.
  CREATE TABLE uploads (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id    INTEGER NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
    provider    TEXT    NOT NULL DEFAULT 'freeframe',
    remote_id   TEXT,
    remote_url  TEXT,
    status      TEXT    NOT NULL DEFAULT 'not_uploaded',
    progress    REAL    NOT NULL DEFAULT 0,
    attempts    INTEGER NOT NULL DEFAULT 0,
    error       TEXT,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE (video_id, provider)
  );

  CREATE INDEX idx_uploads_status ON uploads (status);

  CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value      TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,

  // v2 - datos de la subida a FreeFrame.
  // Se agregan columnas en vez de rehacer la tabla para no tocar las filas
  // que ya existen en la base de quien viene de la version anterior.
  `
  ALTER TABLE uploads ADD COLUMN asset_id      TEXT;
  ALTER TABLE uploads ADD COLUMN version_id    TEXT;
  ALTER TABLE uploads ADD COLUMN project_id    TEXT;
  ALTER TABLE uploads ADD COLUMN s3_prefix     TEXT;
  ALTER TABLE uploads ADD COLUMN total_files   INTEGER;
  ALTER TABLE uploads ADD COLUMN total_bytes   INTEGER;
  ALTER TABLE uploads ADD COLUMN finished_at   TEXT;
  `,

  // v3 - carpeta remota elegida para la publicación.
  `
  ALTER TABLE uploads ADD COLUMN folder_id TEXT;
  `,

  // v4 - identidad estable del contenido para reutilizar conversiones.
  `
  ALTER TABLE videos ADD COLUMN content_hash TEXT;
  CREATE INDEX idx_videos_content_hash ON videos (content_hash, status);
  `,

  // v5 - cada publicación remota es independiente. `uploads` se conserva
  // como tabla legada para migrar instalaciones existentes sin perder enlaces.
  `
  CREATE TABLE publications (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id    INTEGER NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
    provider    TEXT    NOT NULL DEFAULT 'freeframe',
    remote_id   TEXT,
    remote_url  TEXT,
    status      TEXT    NOT NULL DEFAULT 'queued',
    progress    REAL    NOT NULL DEFAULT 0,
    attempts    INTEGER NOT NULL DEFAULT 0,
    error       TEXT,
    asset_id    TEXT,
    version_id  TEXT,
    project_id  TEXT,
    folder_id   TEXT,
    s3_prefix   TEXT,
    total_files INTEGER,
    total_bytes INTEGER,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
  );
  CREATE INDEX idx_publications_video ON publications (video_id, created_at DESC, id DESC);
  CREATE INDEX idx_publications_status ON publications (status);
  INSERT INTO publications (
    video_id, provider, remote_id, remote_url, status, progress, attempts,
    error, asset_id, version_id, project_id, folder_id, s3_prefix,
    total_files, total_bytes, created_at, updated_at, finished_at
  )
  SELECT video_id, provider, remote_id, remote_url, status, progress, attempts,
    error, asset_id, version_id, project_id, folder_id, s3_prefix,
    total_files, total_bytes, created_at, updated_at, finished_at
  FROM uploads
  WHERE status != 'not_uploaded' OR asset_id IS NOT NULL OR remote_url IS NOT NULL;
  `,

  // v6 - cola durable. El proceso principal conserva el destino y la
  // transición conversión -> subida aunque Chromium reinicie el renderer.
  `
  CREATE TABLE publication_jobs (
    id          TEXT PRIMARY KEY,
    label       TEXT NOT NULL,
    file_path   TEXT,
    video_id    INTEGER REFERENCES videos (id) ON DELETE SET NULL,
    project_id  TEXT,
    folder_id   TEXT,
    title       TEXT,
    asset_id    TEXT,
    phase       TEXT NOT NULL DEFAULT 'queued',
    paused_from TEXT,
    percent     REAL,
    eta_sec     REAL,
    error       TEXT,
    result_json TEXT,
    position    INTEGER NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
  );
  CREATE INDEX idx_publication_jobs_phase_position
    ON publication_jobs (phase, position);
  `,

  // v7 - version abierta de la subida en curso. Sin esto, cada reintento
  // abria una version nueva en el servidor, y como el identificador de la
  // version forma parte de la ruta remota, los segmentos que si habian
  // llegado quedaban inalcanzables y habia que reenviarlos todos.
  `
  ALTER TABLE publication_jobs ADD COLUMN version_id TEXT;
  `,

  // v8 - informe de subidas. Las cuatro marcas de tiempo nacen en minutos
  // distintos, asi que viven en la base: si la aplicacion se cierra a media
  // subida, al volver sigue ahi el renglon a medio llenar en vez de perderse.
  `
  CREATE TABLE upload_reports (
    job_id              TEXT PRIMARY KEY,
    video_id            INTEGER REFERENCES videos (id) ON DELETE SET NULL,
    label               TEXT NOT NULL,
    title               TEXT,
    source_path         TEXT,
    convert_started_at  TEXT,
    convert_ended_at    TEXT,
    convert_reused      INTEGER NOT NULL DEFAULT 0,
    upload_started_at   TEXT,
    upload_ended_at     TEXT,
    attempts            INTEGER NOT NULL DEFAULT 1,
    outcome             TEXT,
    error               TEXT,
    backend_id          TEXT,
    backend_label       TEXT,
    profile             TEXT,
    cpu_budget          INTEGER,
    accelerated         INTEGER,
    used_copy           INTEGER,
    total_files         INTEGER,
    total_bytes         INTEGER,
    written_at          TEXT,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_upload_reports_pending
    ON upload_reports (written_at, created_at);
  `,
];

const LATEST_VERSION = MIGRATIONS.length;

/** Estados posibles de un video. */
const VIDEO_STATUS = {
  PENDING: 'pending',
  CONVERTING: 'converting',
  DONE: 'done',
  ERROR: 'error',
  CANCELLED: 'cancelled',
} as const;

/** Estados posibles de una subida. */
const UPLOAD_STATUS = {
  NOT_UPLOADED: 'not_uploaded',
  QUEUED: 'queued',
  UPLOADING: 'uploading',
  DONE: 'done',
  ERROR: 'error',
} as const;

module.exports = {
  MIGRATIONS,
  LATEST_VERSION,
  VIDEO_STATUS,
  UPLOAD_STATUS,
};
