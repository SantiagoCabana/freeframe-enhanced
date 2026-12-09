'use strict';

const { killProcess } = require('./ffmpeg/runner');
import type { ChildProcess } from 'node:child_process';
import type { ConversionJobPhase, ConversionJobSnapshot, VideoId } from '../../shared/contracts/index.js';

/**
 * Registro de conversiones en curso.
 *
 * Permite cancelar un trabajo puntual desde el renderer sin que la capa
 * IPC tenga que manejar referencias a procesos del sistema.
 *
 * La clave es la ruta del archivo de entrada: el renderer solo conoce
 * esa ruta y en la cola no puede haber dos trabajos del mismo archivo.
 */
interface Job {
  child: ChildProcess | null;
  cancelled: boolean;
  videoId: VideoId | null;
  phase: ConversionJobPhase;
  percent: number | null;
  etaSec: number | null;
  startedAt: string;
}

const jobs = new Map<string, Job>();
let notify: (jobs: ConversionJobSnapshot[]) => void = () => {};
const listeners = new Set<(items: ConversionJobSnapshot[]) => void>();
let changedTimer: NodeJS.Timeout | null = null;
let lastChangedAt = 0;

function snapshot(): ConversionJobSnapshot[] {
  return [...jobs.entries()].map(([file, job]) => ({
    file,
    videoId: job.videoId,
    phase: job.phase,
    percent: job.percent,
    etaSec: job.etaSec,
    cancelled: job.cancelled,
    startedAt: job.startedAt
  }));
}

function emitChanged(): void {
  changedTimer = null;
  lastChangedAt = Date.now();
  const items = snapshot();
  notify(items);
  for (const listener of listeners) listener(items);
}

function changed(immediate = false): void {
  if (immediate || Date.now() - lastChangedAt >= 100) {
    if (changedTimer) clearTimeout(changedTimer);
    emitChanged();
    return;
  }
  if (!changedTimer) changedTimer = setTimeout(emitChanged, 100 - (Date.now() - lastChangedAt));
}

function setNotifier(listener: (items: ConversionJobSnapshot[]) => void): void {
  notify = listener;
}

function subscribe(listener: (items: ConversionJobSnapshot[]) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function reserve(key: string): boolean {
  if (jobs.has(key)) return false;
  jobs.set(key, {
    child: null,
    cancelled: false,
    videoId: null,
    phase: 'hashing',
    percent: null,
    etaSec: null,
    startedAt: new Date().toISOString()
  });
  changed(true);
  return true;
}

function register(key: string, child: ChildProcess): void {
  const current = jobs.get(key);
  if (current?.cancelled) {
    current.child = child;
    killProcess(child);
    return;
  }
  if (current) current.child = child;
  else jobs.set(key, {
    child,
    cancelled: false,
    videoId: null,
    phase: 'converting',
    percent: null,
    etaSec: null,
    startedAt: new Date().toISOString()
  });
  changed(true);
}

function unregister(key: string): void {
  jobs.delete(key);
  changed(true);
}

function update(key: string, changes: Partial<Pick<Job, 'videoId' | 'phase' | 'percent' | 'etaSec'>>): void {
  const job = jobs.get(key);
  if (!job) return;
  Object.assign(job, changes);
  changed();
}

/**
 * Cancela un trabajo puntual.
 *
 * Se marca `cancelled` ANTES de matar el proceso: cuando FFmpeg muere
 * devuelve un codigo de error, y esa marca es lo que permite distinguir
 * una cancelacion deliberada de una falla real.
 *
 * @returns {boolean} true si habia un trabajo activo para esa clave
 */
function cancel(key: string): boolean {
  const job = jobs.get(key);
  if (!job) return false;

  job.cancelled = true;
  job.phase = 'cancelled';
  if (job.child) killProcess(job.child);
  changed(true);
  return true;
}

/** Cancela todos los trabajos. Se usa al cerrar la app. */
function cancelAll(): number {
  let count = 0;
  for (const key of jobs.keys()) {
    if (cancel(key)) count += 1;
  }
  return count;
}

function wasCancelled(key: string): boolean {
  const job = jobs.get(key);
  return job ? job.cancelled : false;
}

function isActive(key: string): boolean {
  return jobs.has(key);
}

module.exports = { reserve, register, unregister, cancel, cancelAll, wasCancelled, isActive, update, snapshot, setNotifier, subscribe };
