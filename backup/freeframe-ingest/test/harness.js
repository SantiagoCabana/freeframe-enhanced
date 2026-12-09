'use strict';

/**
 * Postgres temporal para los tests.
 *
 * Levanta una instancia propia en un directorio temporal con su propio puerto,
 * sin sudo y sin tocar la del sistema. Al terminar se destruye entera: los
 * tests no pueden dejar residuo en una base real.
 */

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');

const PG_BIN = '/usr/lib/postgresql/16/bin';
const DB_NAME = 'ingest_test';

function bin(name) {
  return path.join(PG_BIN, name);
}

/** Puerto alto y poco transitado para no chocar con la instancia del sistema. */
function pickPort() {
  return 55000 + Math.floor(Math.random() * 2000);
}

class TestPostgres {
  constructor() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffingest-pg-'));
    this.dataDir = path.join(this.dir, 'data');
    this.sockDir = path.join(this.dir, 'sock');
    this.port = pickPort();
    this.started = false;
  }

  start() {
    fs.mkdirSync(this.sockDir, { recursive: true });

    execFileSync(bin('initdb'), ['-D', this.dataDir, '-A', 'trust', '-U', 'postgres'], {
      stdio: 'pipe'
    });

    execFileSync(
      bin('pg_ctl'),
      [
        '-D', this.dataDir,
        '-l', path.join(this.dir, 'pg.log'),
        '-o', `-p ${this.port} -k ${this.sockDir} -c listen_addresses=127.0.0.1`,
        '-w', 'start'
      ],
      { stdio: 'pipe' }
    );
    this.started = true;

    execFileSync(bin('createdb'), ['-h', '127.0.0.1', '-p', String(this.port), '-U', 'postgres', DB_NAME], {
      stdio: 'pipe'
    });

    return this;
  }

  /** Ejecuta un archivo .sql contra la base de pruebas. */
  loadSql(file) {
    const result = spawnSync(
      bin('psql'),
      ['-h', '127.0.0.1', '-p', String(this.port), '-U', 'postgres', '-d', DB_NAME, '-v', 'ON_ERROR_STOP=1', '-f', file],
      { stdio: 'pipe', encoding: 'utf8' }
    );
    if (result.status !== 0) {
      throw new Error(`psql fallo cargando ${file}: ${result.stderr}`);
    }
  }

  get url() {
    return `postgresql://postgres@127.0.0.1:${this.port}/${DB_NAME}`;
  }

  stop() {
    if (this.started) {
      try {
        execFileSync(bin('pg_ctl'), ['-D', this.dataDir, '-m', 'immediate', '-w', 'stop'], {
          stdio: 'pipe'
        });
      } catch {
        // Si ya murio no importa: el directorio se borra igual.
      }
      this.started = false;
    }
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

/**
 * Datos minimos para ejercitar los endpoints: un proyecto con cuatro usuarios
 * de distinto rol, mas uno que no es miembro.
 */
async function seed(pool) {
  const ids = {
    owner: randomUUID(),
    editor: randomUUID(),
    reviewer: randomUUID(),
    outsider: randomUUID(),
    deactivated: randomUUID(),
    project: randomUUID(),
    otherProject: randomUUID(),
    folder: randomUUID(),
    otherFolder: randomUUID()
  };

  const users = [
    [ids.owner, 'owner@test.local', 'Owner', 'active', 1],
    [ids.editor, 'editor@test.local', 'Editor', 'active', 1],
    [ids.reviewer, 'reviewer@test.local', 'Reviewer', 'active', 1],
    [ids.outsider, 'outsider@test.local', 'Outsider', 'active', 1],
    [ids.deactivated, 'off@test.local', 'Deactivated', 'deactivated', 1]
  ];

  for (const [id, email, name, status, version] of users) {
    await pool.query(
      `INSERT INTO users (id, email, name, status, token_version)
       VALUES ($1, $2, $3, $4::userstatus, $5)`,
      [id, email, name, status, version]
    );
  }

  await pool.query(
    'INSERT INTO projects (id, name, created_by) VALUES ($1, $2, $3), ($4, $5, $6)',
    [ids.project, 'Proyecto de prueba', ids.owner, ids.otherProject, 'Otro proyecto', ids.owner]
  );

  const members = [
    [ids.project, ids.owner, 'owner'],
    [ids.project, ids.editor, 'editor'],
    [ids.project, ids.reviewer, 'reviewer'],
    [ids.otherProject, ids.owner, 'owner']
  ];
  for (const [projectId, userId, role] of members) {
    await pool.query(
      `INSERT INTO project_members (id, project_id, user_id, role)
       VALUES ($1, $2, $3, $4::projectrole)`,
      [randomUUID(), projectId, userId, role]
    );
  }

  await pool.query(
    'INSERT INTO folders (id, project_id, name, created_by) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)',
    [
      ids.folder, ids.project, 'Carpeta', ids.owner,
      ids.otherFolder, ids.otherProject, 'Carpeta ajena', ids.owner
    ]
  );

  return ids;
}

module.exports = { TestPostgres, seed, DB_NAME, PG_BIN };
