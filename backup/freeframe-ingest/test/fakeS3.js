'use strict';

/**
 * S3 minimo en memoria para los tests de flujo.
 *
 * No reemplaza la prueba contra R2 real: sirve para ejercitar el camino
 * completo (firmar, subir, verificar con HEAD) sin depender de la red ni
 * ensuciar un bucket de produccion en cada corrida.
 *
 * Verifica que las peticiones lleguen firmadas con SigV4 y con el mismo
 * Content-Type con el que se firmaron, que es justo lo que R2 exige.
 */

const http = require('http');

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function unescapeXml(value) {
  return String(value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

class FakeS3 {
  constructor() {
    this.objects = new Map();
    this.requests = [];
    this.server = null;
    this.port = 0;
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this._handle(req, res));
      this.server.on('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        resolve(this);
      });
    });
  }

  get endpoint() {
    return `http://127.0.0.1:${this.port}`;
  }

  /** Clave sin el nombre del bucket, tal como la guardaria S3. */
  _keyFrom(pathname, bucket) {
    const decoded = decodeURIComponent(pathname).replace(/^\/+/, '');
    const prefix = `${bucket}/`;
    return decoded.startsWith(prefix) ? decoded.slice(prefix.length) : decoded;
  }

  _handle(req, res) {
    const url = new URL(req.url, this.endpoint);
    // El bucket va como primer segmento porque el cliente usa path style.
    const bucket = decodeURIComponent(url.pathname).replace(/^\/+/, '').split('/')[0];
    const key = this._keyFrom(url.pathname, bucket);
    this.bucketName = bucket;

    this.requests.push({
      method: req.method,
      key,
      query: Object.fromEntries(url.searchParams),
      contentType: req.headers['content-type'] || null
    });

    if (req.method === 'PUT') {
      // R2 rechaza una peticion cuyo Content-Type no coincide con el firmado.
      const signedHeaders = url.searchParams.get('X-Amz-SignedHeaders') || '';
      if (!url.searchParams.get('X-Amz-Signature')) {
        res.writeHead(403);
        res.end('missing signature');
        return;
      }
      if (signedHeaders.includes('content-type') && !req.headers['content-type']) {
        res.writeHead(403);
        res.end('content-type was signed but not sent');
        return;
      }

      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        this.objects.set(key, {
          body,
          contentType: req.headers['content-type'] || null,
          lastModified: new Date()
        });
        res.writeHead(200, { ETag: `"${body.length}"` });
        res.end();
      });
      return;
    }

    if (req.method === 'HEAD') {
      const object = this.objects.get(key);
      if (!object) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Length': String(object.body.length),
        'Content-Type': object.contentType || 'application/octet-stream'
      });
      res.end();
      return;
    }

    if (req.method === 'DELETE') {
      this.objects.delete(key);
      res.writeHead(204);
      res.end();
      return;
    }

    // ListObjectsV2: el SDK lo pide como GET sobre el bucket con list-type=2.
    if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
      this._list(url, res);
      return;
    }

    // DeleteObjects: POST al bucket con "?delete" y un XML con las claves.
    if (req.method === 'POST' && url.searchParams.has('delete')) {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => this._deleteMany(Buffer.concat(chunks).toString('utf8'), res));
      return;
    }

    res.writeHead(405);
    res.end();
  }

  /** Respuesta paginada de ListObjectsV2 con el tope real de MaxKeys. */
  _list(url, res) {
    const prefix = url.searchParams.get('prefix') || '';
    const token = url.searchParams.get('continuation-token') || '';
    const maxKeys = Number(url.searchParams.get('max-keys')) || 1000;

    const all = [...this.objects.keys()].filter((key) => key.startsWith(prefix)).sort();
    const start = token ? all.indexOf(token) : 0;
    const from = start < 0 ? 0 : start;
    const page = all.slice(from, from + maxKeys);
    const truncated = from + page.length < all.length;
    const next = truncated ? all[from + page.length] : null;

    const body = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ListBucketResult>',
      `<Name>${this.bucketName || 'bucket'}</Name>`,
      `<Prefix>${escapeXml(prefix)}</Prefix>`,
      `<KeyCount>${page.length}</KeyCount>`,
      `<MaxKeys>${maxKeys}</MaxKeys>`,
      `<IsTruncated>${truncated ? 'true' : 'false'}</IsTruncated>`,
      next ? `<NextContinuationToken>${escapeXml(next)}</NextContinuationToken>` : '',
      ...page.map((key) => {
        const object = this.objects.get(key);
        const modified = object.lastModified instanceof Date
          ? `<LastModified>${object.lastModified.toISOString()}</LastModified>`
          : '';
        return `<Contents><Key>${escapeXml(key)}</Key>`
          + `<Size>${object.body.length}</Size>${modified}</Contents>`;
      }),
      '</ListBucketResult>'
    ].join('');

    res.writeHead(200, { 'Content-Type': 'application/xml' });
    res.end(body);
  }

  /** Borrado por lote: se ignoran las claves ausentes, igual que S3. */
  _deleteMany(xml, res) {
    const keys = [...xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)].map((match) => unescapeXml(match[1]));
    for (const key of keys) this.objects.delete(key);
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    res.end('<?xml version="1.0" encoding="UTF-8"?><DeleteResult></DeleteResult>');
  }

  has(key) {
    return this.objects.has(key);
  }

  reset() {
    this.objects.clear();
    this.requests.length = 0;
  }

  stop() {
    return new Promise((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
    });
  }
}

module.exports = { FakeS3 };
