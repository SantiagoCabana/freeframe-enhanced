'use strict';

/**
 * Acceso a la base de FreeFrame.
 *
 * El sidecar escribe con SQL crudo en tablas que administra otro proyecto. Eso
 * es un riesgo real: si FreeFrame cambia el esquema, las consultas de aca se
 * rompen. La mitigacion es `verifySchema`, que compara contra
 * information_schema al arrancar y se niega a levantar si algo no cuadra. Asi
 * el fallo aparece al desplegar y no a mitad de la subida de un usuario.
 *
 * Todas las consultas son parametrizadas. No se concatena nunca un valor
 * dentro del SQL.
 */

const { Pool } = require('pg');
const { randomUUID } = require('crypto');

/**
 * Columnas que el sidecar lee o escribe. No es el esquema completo de
 * FreeFrame, solo la parte de la que este servicio depende.
 */
const REQUIRED_COLUMNS = {
  users: ['id', 'email', 'name', 'status', 'token_version', 'deleted_at'],
  projects: ['id', 'name', 'created_by', 'poster_s3_key', 'deleted_at'],
  project_members: ['project_id', 'user_id', 'role', 'deleted_at'],
  folders: ['id', 'project_id', 'deleted_at'],
  assets: [
    'id', 'project_id', 'name', 'asset_type', 'status',
    'folder_id', 'created_by', 'created_at', 'updated_at', 'deleted_at'
  ],
  asset_versions: [
    'id', 'asset_id', 'version_number', 'processing_status',
    'created_by', 'created_at', 'last_activity_at', 'deleted_at'
  ],
  media_files: [
    'id', 'version_id', 'file_type', 'original_filename', 'mime_type',
    'file_size_bytes', 's3_key_raw', 's3_key_processed', 's3_key_thumbnail',
    'width', 'height', 'duration_seconds', 'fps', 'created_at'
  ]
};

/** Jerarquia de roles de FreeFrame (services/permissions.py). */
const ROLE_RANK = { owner: 4, editor: 3, reviewer: 2, viewer: 1 };

let pool = null;

function init(databaseUrl) {
  pool = new Pool({
    connectionString: databaseUrl,
    // Un sidecar de ingesta hace rafagas cortas de consultas ligeras. Diez
    // conexiones alcanzan de sobra y dejan la mayoria del pool de Postgres
    // libre para la API principal, que es la que importa.
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });
  return pool;
}

function getPool() {
  if (!pool) throw new Error('El pool de base de datos no fue inicializado');
  return pool;
}

function query(text, params) {
  return getPool().query(text, params);
}

/**
 * Comprueba que existan las columnas de las que depende este servicio.
 *
 * Devuelve la lista de faltantes en vez de lanzar, para que el arranque pueda
 * imprimirlas todas juntas en vez de una por vez.
 */
async function verifySchema() {
  const tables = Object.keys(REQUIRED_COLUMNS);
  const { rows } = await query(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ANY($1)`,
    [tables]
  );

  const found = new Map();
  for (const row of rows) {
    if (!found.has(row.table_name)) found.set(row.table_name, new Set());
    found.get(row.table_name).add(row.column_name);
  }

  const problems = [];
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    const present = found.get(table);
    if (!present) {
      problems.push(`falta la tabla ${table}`);
      continue;
    }
    const missing = columns.filter((column) => !present.has(column));
    if (missing.length) {
      problems.push(`${table}: faltan columnas ${missing.join(', ')}`);
    }
  }
  return problems;
}

async function initOwnedSchema() {
  await query(`
    CREATE TABLE IF NOT EXISTS desktop_thumbnail_history (
      id UUID PRIMARY KEY,
      asset_id UUID NOT NULL,
      version_id UUID NOT NULL,
      media_file_id UUID NOT NULL,
      object_key VARCHAR(1000) NOT NULL UNIQUE,
      size_bytes BIGINT NOT NULL DEFAULT 0,
      source VARCHAR(20) NOT NULL DEFAULT 'upload',
      is_active BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_desktop_thumbnail_asset
      ON desktop_thumbnail_history(asset_id, created_at DESC)
  `);
}

/** Usuario activo por id, o null. */
async function findActiveUser(userId) {
  const { rows } = await query(
    `SELECT id, email, name, status, token_version
       FROM users
      WHERE id = $1 AND deleted_at IS NULL`,
    [userId]
  );
  const user = rows[0];
  if (!user || user.status === 'deactivated') return null;
  return user;
}

/** Proyecto no borrado por id, o null. */
async function findProject(projectId) {
  const { rows } = await query(
    'SELECT id, name FROM projects WHERE id = $1 AND deleted_at IS NULL',
    [projectId]
  );
  return rows[0] || null;
}

/** Proyectos eliminados que el usuario puede administrar como propietario. */
async function listDeletedOwnedProjects(userId, retentionDays) {
  const { rows } = await query(
    `SELECT p.id, p.name, p.deleted_at
       FROM projects p
       JOIN project_members pm ON pm.project_id = p.id
      WHERE pm.user_id = $1
        AND pm.role = 'owner'
        AND pm.deleted_at IS NULL
        AND p.deleted_at IS NOT NULL
        AND p.deleted_at >= now() - ($2 * interval '1 day')
      ORDER BY p.deleted_at DESC`,
    [userId, retentionDays]
  );
  return rows;
}

/** Assets ya purgados que la API principal aun conserva hasta el recolector. */
async function listPurgedAssetIds(userId, retentionDays) {
  const { rows } = await query(
    `SELECT a.id
       FROM assets a
       JOIN projects p ON p.id = a.project_id
       JOIN project_members pm ON pm.project_id = p.id
      WHERE pm.user_id = $1
        AND pm.deleted_at IS NULL
        AND p.deleted_at IS NULL
        AND a.deleted_at < now() - ($2 * interval '1 day')`,
    [userId, retentionDays]
  );
  return rows.map((row) => row.id);
}

/**
 * Carpetas ya purgadas que la API principal aun conserva hasta el recolector.
 *
 * Gemela de `listPurgedAssetIds`: purgar retrocede `deleted_at` 400 dias, pero
 * FreeFrame no conoce esa marca y sigue listando la carpeta en su papelera. Sin
 * esta lista la carpeta purgada reaparecia al recargar, aunque sus archivos ya
 * no estuvieran en el bucket.
 */
async function listPurgedFolderIds(userId, retentionDays) {
  const { rows } = await query(
    `SELECT f.id
       FROM folders f
       JOIN projects p ON p.id = f.project_id
       JOIN project_members pm ON pm.project_id = p.id
      WHERE pm.user_id = $1
        AND pm.deleted_at IS NULL
        AND p.deleted_at IS NULL
        AND f.deleted_at < now() - ($2 * interval '1 day')`,
    [userId, retentionDays]
  );
  return rows.map((row) => row.id);
}

async function restoreDeletedProject(projectId, userId, retentionDays) {
  const { rows } = await query(
    `UPDATE projects p
        SET deleted_at = NULL
       FROM project_members pm
      WHERE p.id = $1
        AND p.deleted_at IS NOT NULL
        AND p.deleted_at >= now() - ($3 * interval '1 day')
        AND pm.project_id = p.id
        AND pm.user_id = $2
        AND pm.role = 'owner'
        AND pm.deleted_at IS NULL
      RETURNING p.id, p.name`,
    [projectId, userId, retentionDays]
  );
  return rows[0] || null;
}

async function findAsset(assetId) {
  const { rows } = await query(
    'SELECT id, project_id FROM assets WHERE id = $1 AND deleted_at IS NULL',
    [assetId]
  );
  return rows[0] || null;
}

/** Rol del usuario en el proyecto, o null si no es miembro. */
async function findMemberRole(projectId, userId) {
  const { rows } = await query(
    `SELECT role
       FROM project_members
      WHERE project_id = $1 AND user_id = $2 AND deleted_at IS NULL`,
    [projectId, userId]
  );
  return rows[0] ? rows[0].role : null;
}

/** Carpeta que pertenece al proyecto indicado, o null. */
async function findFolder(folderId, projectId) {
  const { rows } = await query(
    `SELECT id FROM folders
      WHERE id = $1 AND project_id = $2 AND deleted_at IS NULL`,
    [folderId, projectId]
  );
  return rows[0] || null;
}

async function searchAssets(userId, text, limit = 20) {
  const { rows } = await query(
    `WITH RECURSIVE folder_paths AS (
       SELECT f.id, f.project_id, f.parent_id, f.name,
              jsonb_build_array(jsonb_build_object('id', f.id, 'name', f.name)) AS path
         FROM folders f WHERE f.deleted_at IS NULL AND f.parent_id IS NULL
       UNION ALL
       SELECT f.id, f.project_id, f.parent_id, f.name,
              fp.path || jsonb_build_object('id', f.id, 'name', f.name)
         FROM folders f JOIN folder_paths fp ON fp.id = f.parent_id
        WHERE f.deleted_at IS NULL
     ), accessible AS (
       SELECT DISTINCT p.id, p.name, p.created_at AS updated_at
         FROM projects p
         LEFT JOIN project_members pm ON pm.project_id = p.id
          AND pm.user_id = $1 AND pm.deleted_at IS NULL
        WHERE p.deleted_at IS NULL AND (p.created_by = $1 OR pm.user_id IS NOT NULL)
     )
     SELECT * FROM (
        SELECT 'project' AS kind, p.id, p.name, ''::text AS status, p.id AS project_id,
              p.name AS project_name, NULL::uuid AS folder_id, NULL::text AS folder_name,
              '[]'::jsonb AS folder_path, p.updated_at, 0 AS rank
         FROM accessible p WHERE p.name ILIKE $2
       UNION ALL
        SELECT 'folder', f.id, f.name, ''::text, f.project_id, p.name, f.id, f.name,
              f.path, p.updated_at, 1
         FROM folder_paths f JOIN accessible p ON p.id = f.project_id
        WHERE f.name ILIKE $2
       UNION ALL
        SELECT 'video', a.id, a.name, a.status::text, a.project_id, p.name, a.folder_id,
              f.name, COALESCE(f.path, '[]'::jsonb), a.updated_at, 2
         FROM assets a JOIN accessible p ON p.id = a.project_id
         LEFT JOIN folder_paths f ON f.id = a.folder_id
        WHERE a.deleted_at IS NULL AND a.asset_type = 'video' AND a.name ILIKE $2
     ) results
      ORDER BY rank, updated_at DESC
      LIMIT $3`,
    [userId, `%${text}%`, Math.max(1, Math.min(50, Number(limit) || 20))]
  );
  return rows;
}

/**
 * Crea asset + version + media_file en una sola transaccion.
 *
 * Es todo o nada a proposito: un asset sin version deja basura invisible en la
 * biblioteca del usuario que nadie puede limpiar desde la interfaz.
 */
async function createIngestRecords(data) {
  // Los ids se generan aca y no con gen_random_uuid() porque esa funcion es
  // nativa recien desde Postgres 13; FreeFrame los genera en Python por la
  // misma razon. Generarlos en el cliente tambien permite construir el
  // prefijo S3 sin depender del orden de los INSERT.
  const assetId = randomUUID();
  const versionId = randomUUID();
  const prefix = data.buildPrefix(data.projectId, assetId, versionId);

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO assets
         (id, project_id, name, asset_type, status, folder_id, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, 'video', 'draft', $4, $5, now(), now())`,
      [assetId, data.projectId, data.assetName, data.folderId, data.userId]
    );

    await client.query(
      `INSERT INTO asset_versions
         (id, asset_id, version_number, processing_status, created_by, created_at, last_activity_at)
       VALUES ($1, $2, 1, 'uploading', $3, now(), now())`,
      [versionId, assetId, data.userId]
    );

    await client.query(
      `INSERT INTO media_files
         (id, version_id, file_type, original_filename, mime_type, file_size_bytes,
          s3_key_raw, width, height, duration_seconds, fps, created_at)
       VALUES ($1, $2, 'video', $3, $4, $5, $6, $7, $8, $9, $10, now())`,
      [
        randomUUID(),
        versionId,
        data.originalFilename,
        'application/vnd.apple.mpegurl',
        data.totalBytes,
        `${prefix}/${data.masterName}`,
        data.width,
        data.height,
        data.durationSeconds,
        data.fps
      ]
    );

    await client.query('COMMIT');
    return { assetId, versionId, prefix };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function createVersionRecords(data) {
  const versionId = randomUUID();
  const prefix = data.buildPrefix(data.projectId, data.assetId, versionId);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // Bloquear el asset serializa el cálculo de MAX+1 entre dos subidas
    // simultáneas y evita violar la unicidad (asset_id, version_number).
    const locked = await client.query(
      'SELECT id FROM assets WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [data.assetId]
    );
    if (!locked.rows.length) {
      const error = new Error('Asset not found');
      error.status = 404;
      throw error;
    }
    const next = await client.query(
      `SELECT COALESCE(MAX(version_number), 0) + 1 AS number
         FROM asset_versions WHERE asset_id = $1`,
      [data.assetId]
    );
    const versionNumber = Number(next.rows[0].number);
    await client.query(
      `INSERT INTO asset_versions
         (id, asset_id, version_number, processing_status, created_by, created_at, last_activity_at)
       VALUES ($1, $2, $3, 'uploading', $4, now(), now())`,
      [versionId, data.assetId, versionNumber, data.userId]
    );
    await client.query(
      `INSERT INTO media_files
         (id, version_id, file_type, original_filename, mime_type, file_size_bytes,
          s3_key_raw, width, height, duration_seconds, fps, created_at)
       VALUES ($1, $2, 'video', $3, 'application/vnd.apple.mpegurl', $4, $5, $6, $7, $8, $9, now())`,
      [randomUUID(), versionId, data.originalFilename, data.totalBytes,
        `${prefix}/${data.masterName}`, data.width, data.height, data.durationSeconds, data.fps]
    );
    await client.query('COMMIT');
    return { versionId, versionNumber, prefix };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Version con los datos de su asset, para validar propiedad y estado.
 *
 * Se trae todo junto porque las tres consultas separadas que hacia el parche
 * Python son innecesarias: un join alcanza.
 */
async function findVersionWithAsset(versionId) {
  const { rows } = await query(
    `SELECT v.id            AS version_id,
            v.created_by    AS version_created_by,
            v.processing_status,
            v.version_number,
            a.id            AS asset_id,
            a.project_id
       FROM asset_versions v
       JOIN assets a ON a.id = v.asset_id
      WHERE v.id = $1 AND v.deleted_at IS NULL AND a.deleted_at IS NULL`,
    [versionId]
  );
  return rows[0] || null;
}

/** Registro de media_file asociado a la version, o null. */
async function findMediaFile(versionId) {
  const { rows } = await query(
    'SELECT id, file_size_bytes FROM media_files WHERE version_id = $1 LIMIT 1',
    [versionId]
  );
  return rows[0] || null;
}

/** Ultima version reproducible y su archivo principal para cambiar portada. */
async function findLatestReadyVersionWithMedia(assetId) {
  const { rows } = await query(
    `SELECT v.id AS version_id, v.asset_id, v.processing_status,
            a.project_id, m.id AS media_file_id, m.s3_key_thumbnail
       FROM asset_versions v
       JOIN assets a ON a.id = v.asset_id
       JOIN media_files m ON m.version_id = v.id
      WHERE v.asset_id = $1
        AND v.deleted_at IS NULL
        AND a.deleted_at IS NULL
        AND v.processing_status = 'ready'
      ORDER BY v.version_number DESC
      LIMIT 1`,
    [assetId]
  );
  return rows[0] || null;
}

async function listThumbnailHistory(assetId) {
  const { rows } = await query(
    `SELECT id, asset_id, version_id, media_file_id, object_key,
            size_bytes, source, is_active, created_at
       FROM desktop_thumbnail_history
      WHERE asset_id = $1
      ORDER BY is_active DESC, created_at DESC`,
    [assetId]
  );
  return rows;
}

async function recordAndActivateThumbnail(data) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    if (data.previousKey && data.previousKey !== data.objectKey) {
      await client.query(
        `INSERT INTO desktop_thumbnail_history
           (id, asset_id, version_id, media_file_id, object_key, size_bytes, source, is_active)
         VALUES ($1, $2, $3, $4, $5, 0, 'generated', false)
         ON CONFLICT (object_key) DO NOTHING`,
        [data.previousId, data.assetId, data.versionId, data.mediaFileId, data.previousKey]
      );
    }
    await client.query(
      'UPDATE desktop_thumbnail_history SET is_active = false WHERE asset_id = $1',
      [data.assetId]
    );
    await client.query(
      `INSERT INTO desktop_thumbnail_history
         (id, asset_id, version_id, media_file_id, object_key, size_bytes, source, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true)
       ON CONFLICT (id) DO UPDATE SET size_bytes = EXCLUDED.size_bytes, is_active = true`,
      [data.id, data.assetId, data.versionId, data.mediaFileId, data.objectKey, data.sizeBytes, data.source]
    );
    await client.query('UPDATE media_files SET s3_key_thumbnail = $2 WHERE id = $1',
      [data.mediaFileId, data.objectKey]);
    const { rows: removed } = await client.query(
      `DELETE FROM desktop_thumbnail_history
        WHERE id IN (
          SELECT id FROM desktop_thumbnail_history
           WHERE asset_id = $1 AND is_active = false
           ORDER BY created_at DESC OFFSET 19
        )
      RETURNING object_key`,
      [data.assetId]
    );
    await client.query('COMMIT');
    return removed.map((row) => row.object_key);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function activateThumbnail(assetId, thumbnailId, currentMediaFileId) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, media_file_id, object_key FROM desktop_thumbnail_history
        WHERE id = $1 AND asset_id = $2`, [thumbnailId, assetId]
    );
    const item = rows[0];
    if (!item) {
      await client.query('ROLLBACK');
      return null;
    }
    await client.query('UPDATE desktop_thumbnail_history SET is_active = (id = $2) WHERE asset_id = $1',
      [assetId, thumbnailId]);
    await client.query('UPDATE media_files SET s3_key_thumbnail = $2 WHERE id = $1',
      [currentMediaFileId, item.object_key]);
    await client.query('COMMIT');
    return item;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Actualiza solo la miniatura del archivo principal ya validado. */
function updateThumbnail(mediaFileId, thumbnailKey) {
  return query(
    `UPDATE media_files
        SET s3_key_thumbnail = $2
      WHERE id = $1`,
    [mediaFileId, thumbnailKey]
  );
}

function touchVersion(versionId) {
  return query(
    'UPDATE asset_versions SET last_activity_at = now() WHERE id = $1',
    [versionId]
  );
}

/** Marca la version reproducible y guarda las claves del bucket. */
async function completeVersion({ versionId, prefix, thumbnailKey, uploadedBytes }) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `UPDATE media_files
          SET s3_key_processed = $2,
              s3_key_thumbnail = COALESCE($3, s3_key_thumbnail),
              file_size_bytes  = COALESCE($4, file_size_bytes)
        WHERE version_id = $1`,
      [versionId, prefix, thumbnailKey, uploadedBytes || null]
    );

    await client.query(
      `UPDATE asset_versions
          SET processing_status = 'ready', last_activity_at = now()
        WHERE id = $1`,
      [versionId]
    );

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function abortVersion(versionId) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT v.id, v.asset_id, v.version_number
         FROM asset_versions v
         JOIN assets a ON a.id = v.asset_id
        WHERE v.id = $1 AND v.deleted_at IS NULL AND a.deleted_at IS NULL
        FOR UPDATE OF v, a`,
      [versionId]
    );
    const version = rows[0];
    if (!version) {
      await client.query('ROLLBACK');
      return { assetDeleted: false };
    }
    await client.query(
      `UPDATE asset_versions
          SET processing_status = 'failed', last_activity_at = now()
        WHERE id = $1`,
      [versionId]
    );
    const activeSibling = await client.query(
      `SELECT 1 FROM asset_versions
        WHERE asset_id = $1
          AND id <> $2
          AND processing_status IN ('ready', 'uploading')
          AND deleted_at IS NULL
        LIMIT 1`,
      [version.asset_id, versionId]
    );
    const assetDeleted = Number(version.version_number) === 1 && activeSibling.rows.length === 0;
    if (assetDeleted) {
      await client.query(
        `UPDATE assets SET deleted_at = now(), updated_at = now()
          WHERE id = $1 AND deleted_at IS NULL`,
        [version.asset_id]
      );
    }
    await client.query('COMMIT');
    return { assetDeleted };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Asset que YA esta en la papelera, con sus versiones y claves de storage.
 *
 * `findAsset` filtra `deleted_at IS NULL` porque sirve para operar sobre
 * contenido vivo; aqui hace falta exactamente lo contrario, asi que no se
 * puede reutilizar. Solo se devuelve lo necesario para validar y borrar: las
 * claves las escribio FreeFrame, no el cliente.
 */
async function findTrashedAssetForPurge(assetId) {
  const { rows } = await query(
    `SELECT a.id            AS asset_id,
            a.project_id,
            a.deleted_at,
            v.id            AS version_id,
            v.processing_status,
            m.s3_key_raw,
            m.s3_key_processed,
            m.s3_key_thumbnail
       FROM assets a
       LEFT JOIN asset_versions v ON v.asset_id = a.id
       LEFT JOIN media_files m ON m.version_id = v.id
      WHERE a.id = $1
      ORDER BY v.version_number NULLS FIRST`,
    [assetId]
  );
  if (!rows.length) return null;
  const first = rows[0];
  return {
    assetId: first.asset_id,
    projectId: first.project_id,
    deletedAt: first.deleted_at,
    versions: rows
      .filter((row) => row.version_id)
      .map((row) => ({
        versionId: row.version_id,
        processingStatus: row.processing_status,
        keyRaw: row.s3_key_raw,
        keyProcessed: row.s3_key_processed,
        keyThumbnail: row.s3_key_thumbnail
      }))
  };
}

/**
 * Deja el asset y sus versiones marcados con una fecha de borrado antigua.
 *
 * No se tocan filas relacionadas (comentarios, enlaces, aprobaciones): sus
 * claves foraneas no tienen ON DELETE CASCADE y reimplementar el purgado
 * relacional de FreeFrame seria fragil. Con la fecha retrocedida, el recolector
 * de FreeFrame se lleva las filas en su siguiente pasada.
 */
async function markAssetPurged(assetId) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE asset_versions
          SET deleted_at = COALESCE(deleted_at, now()) - interval '400 days',
              last_activity_at = now()
        WHERE asset_id = $1`,
      [assetId]
    );
    const { rowCount } = await client.query(
      `UPDATE assets
          SET deleted_at = COALESCE(deleted_at, now()) - interval '400 days',
              updated_at = now()
        WHERE id = $1`,
      [assetId]
    );
    await client.query('COMMIT');
    return rowCount || 0;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Carpeta que YA esta en la papelera, con su subarbol y los assets de dentro.
 *
 * `findFolder` filtra `deleted_at IS NULL` porque sirve para operar sobre
 * contenido vivo, asi que no se puede reutilizar. Una carpeta no tiene prefijo
 * propio en el bucket (las claves son `processed/{proyecto}/{asset}/{version}/`),
 * de modo que purgarla es purgar sus assets uno por uno. Se recorre el subarbol
 * completo: borrar solo el primer nivel dejaria los videos de las subcarpetas
 * pagando almacenamiento sin aparecer en ninguna pantalla.
 */
async function findTrashedFolderForPurge(folderId) {
  const folderResult = await query(
    `SELECT id, project_id, name, deleted_at
       FROM folders
      WHERE id = $1 AND deleted_at IS NOT NULL`,
    [folderId]
  );
  if (!folderResult.rows.length) return null;
  const folder = folderResult.rows[0];

  const subtree = await query(
    `WITH RECURSIVE subtree AS (
         SELECT id FROM folders WHERE id = $1 AND project_id = $2
         UNION ALL
         SELECT f.id
           FROM folders f
           JOIN subtree s ON f.parent_id = s.id
          WHERE f.project_id = $2
     )
     SELECT id FROM subtree`,
    [folderId, folder.project_id]
  );
  const folderIds = subtree.rows.map((row) => row.id);

  const { rows } = await query(
    `SELECT a.id            AS asset_id,
            a.name          AS asset_name,
            a.deleted_at    AS asset_deleted_at,
            v.id            AS version_id,
            v.processing_status,
            m.s3_key_raw,
            m.s3_key_processed,
            m.s3_key_thumbnail
       FROM assets a
       LEFT JOIN asset_versions v ON v.asset_id = a.id
       LEFT JOIN media_files m ON m.version_id = v.id
      WHERE a.project_id = $1
        AND a.folder_id = ANY($2::uuid[])
      ORDER BY a.id, v.version_number NULLS FIRST`,
    [folder.project_id, folderIds]
  );

  const assets = new Map();
  for (const row of rows) {
    if (!assets.has(row.asset_id)) {
      assets.set(row.asset_id, {
        assetId: row.asset_id,
        name: row.asset_name,
        deletedAt: row.asset_deleted_at,
        versions: []
      });
    }
    if (!row.version_id) continue;
    assets.get(row.asset_id).versions.push({
      versionId: row.version_id,
      processingStatus: row.processing_status,
      keyRaw: row.s3_key_raw,
      keyProcessed: row.s3_key_processed,
      keyThumbnail: row.s3_key_thumbnail
    });
  }

  return {
    folderId: folder.id,
    projectId: folder.project_id,
    name: folder.name,
    deletedAt: folder.deleted_at,
    folderIds,
    assets: [...assets.values()]
  };
}

/**
 * Retrocede la fecha de borrado de la carpeta, su subarbol y los assets que
 * contienen, igual que `markProjectPurged` pero con el alcance limitado a esas
 * carpetas. El recolector de FreeFrame se lleva las filas despues.
 */
async function markFolderPurged(folderIds) {
  if (!Array.isArray(folderIds) || !folderIds.length) return 0;
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE asset_versions v
          SET deleted_at = COALESCE(v.deleted_at, now()) - interval '400 days',
              last_activity_at = now()
         FROM assets a
        WHERE v.asset_id = a.id AND a.folder_id = ANY($1::uuid[])`,
      [folderIds]
    );
    await client.query(
      `UPDATE assets
          SET deleted_at = COALESCE(deleted_at, now()) - interval '400 days',
              updated_at = now()
        WHERE folder_id = ANY($1::uuid[])`,
      [folderIds]
    );
    const { rowCount } = await client.query(
      `UPDATE folders
          SET deleted_at = COALESCE(deleted_at, now()) - interval '400 days'
        WHERE id = ANY($1::uuid[])`,
      [folderIds]
    );
    await client.query('COMMIT');
    return rowCount || 0;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Estado de todas las versiones de un proyecto, borradas o no.
 *
 * Es la referencia contra la que se decide si un objeto del bucket esta
 * huerfano. Se lee de `asset_versions` y no de `media_files` a proposito: una
 * version que se corto a mitad de subida nunca llego a escribir su
 * `s3_key_processed`, y mirando solo las claves registradas se tomarian por
 * huerfanos objetos de una subida que todavia puede completarse.
 *
 * No basta con saber que la version existe: una subida cortada deja su fila
 * para siempre (abortar la marca `failed`, cortarla en seco la deja clavada en
 * `uploading`), asi que sus archivos pasaban por legitimos y el barrido nunca
 * los veia. Hace falta el estado para separar lo que todavia puede ser un video
 * de lo que no va a serlo nunca.
 *
 * Tambien se devuelve si el asset esta en la papelera: de eso no opina el
 * barrido, porque el usuario tiene su propio boton de borrado definitivo.
 */
async function listProjectVersionStates(projectId) {
  const { rows } = await query(
    `SELECT v.id,
            v.processing_status,
            v.last_activity_at,
            v.created_at,
            (v.deleted_at IS NOT NULL) AS version_deleted,
            (a.deleted_at IS NOT NULL) AS asset_deleted
       FROM asset_versions v
       JOIN assets a ON a.id = v.asset_id
      WHERE a.project_id = $1`,
    [projectId]
  );
  return rows.map((row) => ({
    id: String(row.id),
    processingStatus: row.processing_status,
    lastActivityAt: row.last_activity_at,
    createdAt: row.created_at,
    versionDeleted: row.version_deleted === true,
    assetDeleted: row.asset_deleted === true
  }));
}

/**
 * Lee todo el alcance de almacenamiento de un proyecto eliminado. Las claves
 * exactas adicionales (poster y miniaturas históricas) salen de relaciones de
 * la base; los HLS se enumeran después bajo los dos prefijos del proyecto.
 */
async function findDeletedProjectForPurge(projectId) {
  const projectResult = await query(
    `SELECT id, name, poster_s3_key, deleted_at
       FROM projects
      WHERE id = $1 AND deleted_at IS NOT NULL`,
    [projectId]
  );
  if (!projectResult.rows.length) return null;

  const versions = await query(
    `SELECT v.processing_status, m.s3_key_raw, m.s3_key_processed, m.s3_key_thumbnail
       FROM assets a
       JOIN asset_versions v ON v.asset_id = a.id
       LEFT JOIN media_files m ON m.version_id = v.id
      WHERE a.project_id = $1`,
    [projectId]
  );
  const thumbnails = await query(
    `SELECT h.object_key
       FROM desktop_thumbnail_history h
       JOIN assets a ON a.id = h.asset_id
      WHERE a.project_id = $1`,
    [projectId]
  );
  const project = projectResult.rows[0];
  return {
    projectId: project.id,
    name: project.name,
    posterKey: project.poster_s3_key,
    versions: versions.rows.map((row) => ({
      processingStatus: row.processing_status,
      keyRaw: row.s3_key_raw,
      keyProcessed: row.s3_key_processed,
      keyThumbnail: row.s3_key_thumbnail
    })),
    thumbnailKeys: thumbnails.rows.map((row) => row.object_key).filter(Boolean)
  };
}

async function markProjectPurged(projectId) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE asset_versions v
          SET deleted_at = COALESCE(v.deleted_at, now()) - interval '400 days',
              last_activity_at = now()
         FROM assets a
        WHERE v.asset_id = a.id AND a.project_id = $1`,
      [projectId]
    );
    await client.query(
      `UPDATE assets
          SET deleted_at = COALESCE(deleted_at, now()) - interval '400 days',
              updated_at = now()
        WHERE project_id = $1`,
      [projectId]
    );
    await client.query(
      `UPDATE folders
          SET deleted_at = COALESCE(deleted_at, now()) - interval '400 days'
        WHERE project_id = $1`,
      [projectId]
    );
    const { rowCount } = await client.query(
      `UPDATE projects
          SET deleted_at = COALESCE(deleted_at, now()) - interval '400 days'
        WHERE id = $1 AND deleted_at IS NOT NULL`,
      [projectId]
    );
    await client.query('COMMIT');
    return rowCount || 0;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function repairFailedInitialAssets() {
  const { rowCount } = await query(
    `UPDATE assets a
        SET deleted_at = now(), updated_at = now()
      WHERE a.deleted_at IS NULL
        AND a.asset_type = 'video'
        AND a.status = 'draft'
        AND EXISTS (
          SELECT 1 FROM asset_versions v
          JOIN media_files m ON m.version_id = v.id
           WHERE v.asset_id = a.id
             AND v.version_number = 1
             AND v.processing_status = 'failed'
             AND v.deleted_at IS NULL
             AND m.mime_type = 'application/vnd.apple.mpegurl'
             AND m.s3_key_raw = 'processed/' || a.project_id::text || '/' || a.id::text || '/' || v.id::text || '/master.m3u8'
        )
        AND NOT EXISTS (
          SELECT 1 FROM asset_versions v
           WHERE v.asset_id = a.id
             AND v.processing_status IN ('ready', 'uploading')
             AND v.deleted_at IS NULL
        )`
  );
  return rowCount || 0;
}

async function close() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

module.exports = {
  REQUIRED_COLUMNS,
  ROLE_RANK,
  init,
  getPool,
  query,
  verifySchema,
  initOwnedSchema,
  findActiveUser,
  findProject,
  listDeletedOwnedProjects,
  listPurgedAssetIds,
  listPurgedFolderIds,
  restoreDeletedProject,
  findAsset,
  findMemberRole,
  findFolder,
  searchAssets,
  createIngestRecords,
  createVersionRecords,
  findVersionWithAsset,
  findMediaFile,
  findLatestReadyVersionWithMedia,
  updateThumbnail,
  listThumbnailHistory,
  recordAndActivateThumbnail,
  activateThumbnail,
  touchVersion,
  completeVersion,
  abortVersion,
  findTrashedAssetForPurge,
  markAssetPurged,
  findTrashedFolderForPurge,
  markFolderPurged,
  listProjectVersionStates,
  findDeletedProjectForPurge,
  markProjectPurged,
  repairFailedInitialAssets,
  close
};
