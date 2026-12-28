'use strict';

import type {
  PublicationJobInput,
  PublicationJobSnapshot,
  PublicationPhase,
  UploadOptions,
  UploadResult,
  VideoId
} from '../../shared/contracts/index.js';
import { guarded } from './ui-guard.js';

export type { PublicationPhase };

export interface PublicationJob {
  id: string;
  label: string;
  phase: PublicationPhase;
  filePath?: string;
  videoId?: VideoId;
  options: Omit<UploadOptions, 'videoId'>;
  error?: string;
  percent?: number | null;
  etaSec?: number | null;
  pausedFrom?: 'queued' | 'uploading';
  upload?: UploadResult | null;
  reconnecting?: boolean;
}

export interface PublicationResult {
  job: PublicationJob;
  upload?: UploadResult;
}

export interface PublicationTicket {
  job: PublicationJob;
  done: Promise<PublicationResult>;
}

type Listener = (jobs: readonly PublicationJob[]) => void;
interface PendingTicket {
  job: PublicationJob;
  resolve: (result: PublicationResult) => void;
}

const jobs: PublicationJob[] = [];
const listeners = new Set<Listener>();
const pending = new Map<string, PendingTicket>();
let sequence = 0;
let bound = false;

function fromSnapshot(item: PublicationJobSnapshot): PublicationJob {
  const job: PublicationJob = {
    id: item.id,
    label: item.label,
    phase: item.phase,
    options: { ...item.options },
    percent: item.percent,
    etaSec: item.etaSec
  };
  if (item.filePath) job.filePath = item.filePath;
  if (item.videoId !== null) job.videoId = item.videoId;
  if (item.error) job.error = item.error;
  if (item.pausedFrom) job.pausedFrom = item.pausedFrom;
  if (item.upload) job.upload = item.upload;
  if (item.reconnecting) job.reconnecting = true;
  return job;
}

function notify(): void {
  const current = jobs.map((job) => ({ ...job, options: { ...job.options } }));
  // Cada oyente va aislado: esto corre dentro de un callback de ipcRenderer y
  // un fallo en el panel de actividad no debe dejar sin avisar a la biblioteca
  // ni propagar hasta el puente, que es como se perdia la interfaz entera.
  for (const listener of listeners) guarded('publicationQueue.listener', listener)(current);
  guarded('publicationQueue.event', () => {
    document.dispatchEvent(new CustomEvent('publication-queue:changed', { detail: current }));
  })();
}

/**
 * Funde el estado recibido con lo que ya habia en pantalla.
 *
 * Antes se reemplazaba el arreglo entero. Si la respuesta traia solo una parte
 * de la cola, el resto de los trabajos desaparecia de la vista hasta el
 * siguiente aviso del proceso principal, y luego reaparecian todos de golpe.
 * Fundiendo, una respuesta parcial nunca puede borrar trabajos vivos; solo el
 * aviso completo del proceso principal retira los que ya no existen.
 */
function mergeSnapshots(items: PublicationJobSnapshot[], authoritative: boolean): PublicationJob[] {
  const next = items.map(fromSnapshot);
  if (authoritative) return next;
  const byId = new Map(next.map((job) => [job.id, job]));
  const merged = jobs.map((job) => byId.get(job.id) ?? job);
  const known = new Set(merged.map((job) => job.id));
  for (const job of next) if (!known.has(job.id)) merged.push(job);
  return merged;
}

function applySnapshots(items: PublicationJobSnapshot[], authoritative = true): void {
  const next = mergeSnapshots(items, authoritative);
  jobs.splice(0, jobs.length, ...next);
  for (const job of next) {
    const ticket = pending.get(job.id);
    if (!ticket) continue;
    Object.assign(ticket.job, job);
    if (['done', 'error', 'cancelled'].includes(job.phase)) {
      pending.delete(job.id);
      const result: PublicationResult = { job: { ...job } };
      if (job.upload) result.upload = job.upload;
      ticket.resolve(result);
    }
  }
  notify();
}

function bind(): void {
  if (bound) return;
  // Sin puente no hay nada que escuchar todavia. Se vuelve a intentar en la
  // siguiente llamada en vez de darse por enlazado: marcarlo antes de
  // conseguirlo dejaba la cola muda el resto de la sesion, con el panel
  // mostrando trabajos viejos que nunca avanzaban.
  const bridge = window.api?.publications;
  if (!bridge) return;
  // El proceso principal es la unica fuente que puede retirar trabajos.
  bridge.onJobs((items: PublicationJobSnapshot[]) => applySnapshots(items, true));
  bound = true;
  void bridge.jobs().then((items) => applySnapshots(items, true));
}

function makeId(): string {
  sequence += 1;
  return `publication-${Date.now()}-${sequence}`;
}

function enqueue(inputs: PublicationJobInput[]): PublicationTicket[] {
  bind();
  const tickets = inputs.map((input) => {
    const job: PublicationJob = {
      id: input.id,
      label: input.label,
      phase: 'queued',
      options: { ...input.options }
    };
    if (input.filePath) job.filePath = input.filePath;
    if (input.videoId !== null && input.videoId !== undefined) job.videoId = input.videoId;
    let resolve!: (result: PublicationResult) => void;
    const done = new Promise<PublicationResult>((settle) => { resolve = settle; });
    pending.set(job.id, { job, resolve });
    return { job, done };
  });
  // Respuesta de encolado: se funde, nunca reemplaza. Aunque el proceso
  // principal devuelva la cola completa, fundir deja la interfaz a prueba de
  // una respuesta parcial en lugar de borrar lo que el usuario esta viendo.
  void window.api.publications.enqueue(inputs).then((items) => applySnapshots(items, false)).catch((caught: unknown) => {
    const error = caught instanceof Error ? caught.message : String(caught);
    for (const ticket of tickets) {
      const stored = pending.get(ticket.job.id);
      ticket.job.phase = 'error';
      ticket.job.error = error;
      pending.delete(ticket.job.id);
      const result: PublicationResult = { job: { ...ticket.job } };
      stored?.resolve(result);
    }
    notify();
  });
  return tickets;
}

export function enqueueVideo(videoId: VideoId, label: string,
  options: Omit<UploadOptions, 'videoId'>): PublicationTicket {
  return enqueue([{ id: makeId(), videoId, label, options }])[0]!;
}

export function enqueueFiles(filePaths: string[], options: Omit<UploadOptions, 'videoId' | 'title'>): PublicationTicket[] {
  return enqueue(filePaths.map((filePath) => {
    const filename = filePath.split(/[\\/]/).pop() || 'Video';
    return {
      id: makeId(),
      filePath,
      label: filename,
      options: { ...options, title: filename.replace(/\.[^.]+$/, '') }
    };
  }));
}

export function enqueueFile(filePath: string, label: string,
  options: Omit<UploadOptions, 'videoId'>): PublicationTicket {
  return enqueue([{ id: makeId(), filePath, label, options }])[0]!;
}

export async function cancelPublication(jobId: string): Promise<boolean> {
  const job = jobs.find((item) => item.id === jobId);
  if (!job || !['queued', 'paused', 'converting', 'uploading'].includes(job.phase)) return false;
  return (await window.api.publications.cancel(jobId)).cancelled;
}

export async function cancelAllPublications(): Promise<number> {
  return (await window.api.publications.cancelAll()).cancelled;
}

export async function resumeAllPublications(): Promise<number> {
  return (await window.api.publications.resumeAll()).resumed;
}

export async function pausePublication(jobId: string): Promise<boolean> {
  return (await window.api.publications.pause(jobId, true)).paused;
}

export async function resumePublication(jobId: string): Promise<boolean> {
  return (await window.api.publications.pause(jobId, false)).paused === false;
}

/**
 * Devuelve a la cola un trabajo que quedo en error.
 *
 * Se filtra por fase aca y no solo en el proceso principal para que un doble
 * clic no mande dos peticiones: la primera ya cambio la fase, asi que la
 * segunda no encuentra nada que reintentar.
 */
export async function retryPublication(jobId: string): Promise<boolean> {
  const job = jobs.find((item) => item.id === jobId);
  if (!job || job.phase !== 'error') return false;
  return (await window.api.publications.retry(jobId)).retried;
}

export function publicationJobs(): readonly PublicationJob[] {
  bind();
  return jobs.map((job) => ({ ...job, options: { ...job.options } }));
}

export function onPublicationQueue(listener: Listener): () => void {
  bind();
  listeners.add(listener);
  listener(publicationJobs());
  return () => listeners.delete(listener);
}
