'use client'

import * as React from 'react'
import { useTranslations } from 'next-intl'
import { AlertTriangle, Clock, Cog, UploadCloud } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useDesktopJobs } from '@/hooks/use-desktop-jobs'
import type { DesktopJob } from '@/types'

/**
 * Lo que los equipos del proyecto están convirtiendo y subiendo ahora mismo.
 *
 * Publicar desde la aplicación de escritorio pasa en la máquina de quien sube y
 * puede durar horas: el archivo se convierte entero antes de empezar a viajar.
 * Hasta ahora eso era invisible desde la web, así que un vídeo en camino se veía
 * igual que uno que nadie había empezado, y la única forma de saberlo era
 * preguntar. Peor todavía: una subida cortada por un reinicio parecía seguir en
 * marcha para siempre.
 *
 * El panel aparece solo cuando hay algo que contar. Un proyecto en calma no
 * gana nada con una sección vacía ocupando el sitio de los vídeos.
 */

/** "2 h 15 min", "8 min", "40 s": lo justo para saber si conviene esperar. */
function formatEta(seconds: number | null): string | null {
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

function JobRow({ job }: { job: DesktopJob }) {
  const t = useTranslations('library')
  const eta = job.is_stalled ? null : formatEta(job.eta_sec)
  // Sin porcentaje la barra no se dibuja: una barra a cero dice "no avanza",
  // que es distinto de "todavía no se sabe cuánto lleva".
  const percent = job.percent == null ? null : Math.max(0, Math.min(100, job.percent))

  return (
    <li className="min-w-0 rounded-lg border border-border bg-bg-secondary px-3 py-2">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm text-text-primary">{job.label}</p>
        <JobBadge job={job} />
      </div>
      <p className="mt-0.5 truncate text-xs text-text-tertiary">
        {job.user_name && <>{t('desktopJobsBy', { name: job.user_name })}</>}
        {job.user_name && eta && <> &middot; </>}
        {eta && t('desktopJobsRemaining', { time: eta })}
      </p>
      {percent != null && (
        <div
          role="progressbar"
          aria-valuenow={Math.round(percent)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={job.label}
          className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/5"
        >
          <div
            className={cn('h-full rounded-full transition-[width] duration-500',
              job.is_stalled ? 'bg-amber-500/60' : 'bg-accent')}
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </li>
  )
}

export function DesktopJobsPanel({ projectId }: { projectId: string }) {
  const t = useTranslations('library')
  const { jobs } = useDesktopJobs(projectId)

  if (jobs.length === 0) return null

  return (
    <section aria-label={t('desktopJobs')} className="min-w-0">
      <div className="flex items-baseline gap-2">
        <h2 className="text-sm font-medium text-text-primary">{t('desktopJobs')}</h2>
        <p className="min-w-0 truncate text-xs text-text-tertiary">{t('desktopJobsHint')}</p>
      </div>
      <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {jobs.map((job) => (
          <JobRow key={job.id} job={job} />
        ))}
      </ul>
    </section>
  )
}
