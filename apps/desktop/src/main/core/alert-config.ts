'use strict';

const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');
const serverConfig = require('./server-config');

const FILE_NAME = 'critical-alert-relay.bin';

/** El intermediario por defecto vive en el servidor configurado; sin el no hay. */
function defaultUrl(): string {
  const base = serverConfig.apiUrl();
  return base ? `${base}/alerts/critical` : '';
}

interface AlertRelayConfig {
  url: string;
  token: string;
}

interface StoredAlertRelayConfig {
  url?: unknown;
  token?: unknown;
}

interface SaveAlertRelayConfig {
  url?: string;
  token?: string;
}

function configPath() { return path.join(app.getPath('userData'), FILE_NAME); }

function encryptionAvailable() {
  try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
}

function validateUrl(value: unknown): string {
  const url = String(value || defaultUrl()).trim();
  if (!url) throw new Error('Configura el servidor de FreeFrame antes de activar las alertas.');
  if (!/^https:\/\//i.test(url)) throw new Error('La URL del intermediario debe usar HTTPS.');
  return url;
}

function load(): AlertRelayConfig | null {
  if (!encryptionAvailable()) return null;
  try {
    const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(configPath()))) as StoredAlertRelayConfig;
    const token = String(parsed.token || '').trim();
    return token ? { url: validateUrl(parsed.url), token } : null;
  } catch { return null; }
}

function status() {
  const current = load();
  return {
    configured: Boolean(current),
    encryptionAvailable: encryptionAvailable(),
    url: current ? current.url : (defaultUrl() || null)
  };
}

function save({ url, token }: SaveAlertRelayConfig = {}) {
  if (!encryptionAvailable()) throw new Error('El sistema no ofrece almacenamiento seguro para guardar el token.');
  const normalizedToken = String(token || '').trim();
  if (normalizedToken.length < 32) throw new Error('El token debe tener al menos 32 caracteres.');
  const target = configPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, safeStorage.encryptString(JSON.stringify({
    url: validateUrl(url), token: normalizedToken
  })), { mode: 0o600 });
  return status();
}

function clear() {
  try { fs.unlinkSync(configPath()); } catch { /* ausente equivale a vacio */ }
  return status();
}

module.exports = { load, status, save, clear, defaultUrl, FILE_NAME };
