'use client'

import * as React from 'react'
import { useTranslations } from 'next-intl'
import { AlertCircle, AlertTriangle, Ban, Clock, Cog, MonitorUp, UploadCloud } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { DesktopJob } from '@/types'

/**
 * Una fila del panel de Subidas para un vídeo que llega desde la aplicación de
 * escritorio.
 *
 * Publicar desde la app pasa en la máquina de quien sube y puede durar horas:
 * el archivo se convierte entero antes de empezar a viajar. La fila dice lo
 * justo: qué vídeo, a dónde va, quién lo sube y cómo va. No tiene botones:
 * pausar o cancelar se hace en la app, que es la que tiene el archivo.
 */

/** "2 h 15 min", "8 min", "40 s": lo justo para saber si conviene esperar. */
export function formatEta(seconds: number | null): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null
  if (seconds < 60) return `${Math.round(seconds)} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`
}

function JobBadge({ job }: { job: DesktopJob }) {
  const t = useTranslations('library')

  if (job.phase === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-500/10 px-2 py-0.5 text-[10px] font-medium text-red-400">
        <AlertCircle className="h-2.5 w-2.5" />
        {t('desktopJobsFailed')}
      </span>
    )
  }

  if (job.phase === 'cancelled') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-white/5 px-2 py-0.5 text-[10px] font-medium text-text-tertiary">
        <Ban className="h-2.5 w-2.5" />
        {t('desktopJobsCancelled')}
      </span>
    )
  }

  // Un equipo que dejó de informar manda sobre la fase: por dentro sigue
  // "subiendo", pero nadie está subiendo nada.
  if (job.is_stalled) {
    return (
      <span
        title={t('desktopJobsStalledHint')}
        className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-400"
      >
        <AlertTriangle className="h-2.5 w-2.5" />
        {t('desktopJobsStalled')}
      </span>
    )
  }

  if (job.phase === 'converting') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-medium text-accent">
        <Cog className="h-2.5 w-2.5 animate-spin" />
        {t('desktopJobsConverting')}
      </span>
    )
  }

  if (job.phase === 'uploading') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-medium text-accent">
        <UploadCloud className="h-2.5 w-2.5" />
        {t('desktopJobsUploading')}
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-white/5 px-2 py-0.5 text-[10px] font-medium text-text-tertiary">
      <Clock className="h-2.5 w-2.5" />
      {t('desktopJobsWaiting')}
    </span>
  )
}

export function DesktopJobRow({ job }: { job: DesktopJob }) {
  const t = useTranslations('library')
  const finished = job.phase === 'failed' || job.phase === 'cancelled'
  const eta = job.is_stalled || finished ? null : formatEta(job.eta_sec)
  // Sin porcentaje la barra no se dibuja: una barra a cero dice "no avanza",
  // que es distinto de "todavía no se sabe cuánto lleva".
  const percent = finished || job.percent == null ? null : Math.max(0, Math.min(100, job.percent))
  const where = [job.project_name, job.folder_name].filter(Boolean).join(' › ')

  return (
    <div data-testid="desktop-job-row" className="px-4 py-2.5 hover:bg-white/[0.02] transition-colors">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-bg-tertiary text-text-tertiary">
          <MonitorUp className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-text-primary">{job.label}</p>
            <JobBadge job={job} />
          </div>
          {where && (
            <p className="mt-0.5 truncate text-[11px] text-text-secondary" title={where}>{where}</p>
          )}
          <p className="mt-0.5 truncate text-[11px] text-text-tertiary">
            <span className="mr-1.5 rounded bg-white/5 px-1 py-px text-[9px] font-semibold uppercase tracking-wide text-text-tertiary">
              {t('desktopJobsApp')}
            </span>
            {job.user_name && t('desktopJobsBy', { name: job.user_name })}
            {job.user_name && (eta || percent != null) && <> &middot; </>}
            {percent != null && `${Math.round(percent)}%`}
            {percent != null && eta && <> &middot; </>}
            {eta && t('desktopJobsRemaining', { time: eta })}
          </p>
          {job.phase === 'failed' && job.error && (
            <p className="mt-1 line-clamp-2 text-[11px] text-red-400" title={job.error}>{job.error}</p>
          )}
          {percent != null && (
            <div
              role="progressbar"
              aria-valuenow={Math.round(percent)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={job.label}
              className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/5"
            >
              <div
                className={cn('h-full rounded-full transition-[width] duration-500',
                  job.is_stalled ? 'bg-amber-500/60' : 'bg-accent')}
                style={{ width: `${percent}%` }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
