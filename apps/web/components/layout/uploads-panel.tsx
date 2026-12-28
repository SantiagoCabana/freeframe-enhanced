'use client'

import * as React from 'react'
import Link from 'next/link'
import useSWR from 'swr'
import { useLocale, useTranslations } from 'next-intl'
import { CheckCircle, FileIcon, Film, Loader2, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import { useUploadsPanel } from '@/stores/uploads-panel-store'
import { useDesktopJobs, isDesktopJobActive, isDesktopJobMoving } from '@/hooks/use-desktop-jobs'
import type { AssetResponse, DesktopJob } from '@/types'
import { DesktopJobRow } from './desktop-job-row'

type FilterTab = 'active' | 'complete' | 'failed'

// shortcut: only the 20 most recent, without paging; add paging if people need older ones here.
const COMPLETED_KEY = '/me/assets?filter=owned&skip=0&limit=20'

function relativeTime(at: string, locale: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(at).getTime()) / 1000))
  const [amount, unit] = seconds < 3600 ? [Math.floor(seconds / 60), 'minute'] as const
    : seconds < 86400 ? [Math.floor(seconds / 3600), 'hour'] as const
    : seconds < 2592000 ? [Math.floor(seconds / 86400), 'day'] as const
    : seconds < 31536000 ? [Math.floor(seconds / 2592000), 'month'] as const
    : [Math.floor(seconds / 31536000), 'year'] as const
  return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-amount, unit)
}

function JobList({ jobs }: { jobs: DesktopJob[] }) {
  const t = useTranslations('uploadsPanel')
  return (
    <div>
      <div className="px-4 pt-4 pb-1">
        <span data-testid="upload-group" className="text-[10px] font-medium text-text-tertiary uppercase tracking-wider">
          {t('desktopApp')}
        </span>
      </div>
      <ul className="flex flex-col gap-1 px-2">
        {jobs.map((job) => (
          <li key={job.id}>
            <DesktopJobRow job={job} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function CompletedList({ assets, onOpen }: { assets: AssetResponse[]; onOpen: () => void }) {
  const locale = useLocale()
  return (
    <ul className="flex flex-col gap-1 px-2 pt-2">
      {assets.map((asset) => {
        const version = asset.latest_version
        return (
          <li key={asset.id}>
            <Link
              href={`/projects/${asset.project_id}/assets/${asset.id}`}
              onClick={onOpen}
              data-testid="completed-upload"
              className="flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-bg-hover transition-colors"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-bg-tertiary text-text-tertiary">
                <Film className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-text-primary">{asset.name}</span>
                {version && (
                  <span className="block truncate text-[11px] text-text-tertiary">
                    {relativeTime(version.last_activity_at ?? version.created_at, locale)}
                  </span>
                )}
              </span>
              <CheckCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-status-success" />
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

/** The uploads the desktop app is running or recently finished. The web does not upload video. */
export function UploadsPanel({
  railCollapsed = true,
}: {
  /** Whether the sidebar is the 52px rail or expanded to 220px. The panel
   *  opens against its right edge, so it has to know which. */
  railCollapsed?: boolean
} = {}) {
  const t = useTranslations('uploadsPanel')
  const panelOpen = useUploadsPanel((s) => s.open)
  const setPanelOpen = useUploadsPanel((s) => s.setOpen)
  const [filter, setFilter] = React.useState<FilterTab>('active')
  // Asked for only while the panel is open.
  const { jobs } = useDesktopJobs(panelOpen)
  const { data: owned, isLoading: completedLoading } = useSWR<AssetResponse[]>(
    panelOpen && filter === 'complete' ? COMPLETED_KEY : null,
    (key: string) => api.get<AssetResponse[]>(key),
  )

  if (!panelOpen) return null

  const active = jobs.filter(isDesktopJobActive)
  const failed = jobs.filter((job) => !isDesktopJobActive(job))
  // A job someone cancelled is listed under Failed, labelled «Cancelled», but
  // it is not a failure: only real failures light the red mark.
  const broken = failed.filter((job) => job.phase === 'failed').length
  const completed = (owned ?? []).filter((asset) => asset.latest_version?.processing_status === 'ready')
  const moving = active.some(isDesktopJobMoving)
  const close = () => setPanelOpen(false)

  const tabs: { id: FilterTab; label: string; count: number }[] = [
    { id: 'active', label: t('active'), count: active.length },
    { id: 'complete', label: t('complete'), count: completed.length },
    { id: 'failed', label: t('failed'), count: failed.length },
  ]
  const listedJobs = filter === 'active' ? active : filter === 'failed' ? failed : []
  const empty = filter === 'complete' ? !completedLoading && completed.length === 0 : listedJobs.length === 0

  return (
    <>
      {/* Backdrop. It starts where the rail ends, as the panel does, so the
          rail stays usable while the panel is open. */}
      <div
        className={cn('fixed top-0 right-0 bottom-0 left-[52px] z-40', !railCollapsed && 'md:left-[220px]')}
        onClick={close}
      />

      {/* Panel. The expanded offset is gated at `md`: on a phone 220 + 380 is
          wider than the screen and the close button would fall off it. */}
      <div
        className={cn(
          'fixed left-safe top-0 z-50 h-dvh w-[min(380px,calc(100vw-52px))]',
          '[--ff-left:52px]',
          !railCollapsed && 'md:[--ff-left:220px]',
          'border-r border-border bg-bg-secondary shadow-2xl flex flex-col pb-safe animate-in slide-in-from-left-4 duration-150',
        )}
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-4">
          <h2 className="text-sm font-semibold text-text-primary">
            {t('title')}
            {active.length > 0 && (
              <span className="ml-1.5 inline-flex items-center gap-1.5 text-xs font-normal text-accent">
                {moving && (
                  <span data-testid="uploads-in-progress" aria-hidden="true" className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-60" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
                  </span>
                )}
                {t('appCount', { count: active.length })}
              </span>
            )}
          </h2>
          <button
            type="button"
            aria-label={t('close')}
            onClick={close}
            className="h-7 w-7 flex items-center justify-center rounded text-text-tertiary hover:text-text-primary hover:bg-bg-hover transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-3 pt-2.5 pb-1 shrink-0">
          <div className="flex items-center bg-bg-tertiary rounded-lg p-0.5">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                aria-pressed={filter === tab.id}
                className={cn(
                  'flex-1 py-1.5 text-[11px] font-medium rounded-md transition-all',
                  filter === tab.id ? 'bg-bg-elevated text-text-primary shadow-sm' : 'text-text-tertiary hover:text-text-secondary',
                )}
              >
                {tab.label}
                {tab.id === 'failed' && broken > 0 && (
                  <span
                    role="img"
                    aria-label={t('somethingFailed')}
                    data-testid="failed-alert"
                    className="ml-1 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-status-error align-[-2px] text-[9px] font-bold leading-none text-white"
                  >
                    !
                  </span>
                )}
                {tab.count > 0 && (
                  <span className={cn('ml-1 text-[10px]', filter === tab.id ? 'text-text-secondary' : 'text-text-quaternary')}>
                    {tab.count}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {filter === 'complete' && completedLoading ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-text-tertiary" />
            </div>
          ) : empty ? (
            <div className="flex flex-col items-center justify-center h-full text-center px-6">
              <div className="h-12 w-12 rounded-full bg-bg-tertiary flex items-center justify-center mb-3">
                <FileIcon className="h-6 w-6 text-text-tertiary" />
              </div>
              <p className="text-sm text-text-secondary">
                {t(filter === 'active' ? 'emptyActive' : filter === 'complete' ? 'emptyComplete' : 'emptyFailed')}
              </p>
              <p className="text-xs text-text-tertiary mt-1">
                {t(filter === 'active' ? 'emptyActiveHint' : filter === 'complete' ? 'emptyCompleteHint' : 'emptyFailedHint')}
              </p>
            </div>
          ) : filter === 'complete' ? (
            <CompletedList assets={completed} onOpen={close} />
          ) : (
            <JobList jobs={listedJobs} />
          )}
        </div>
      </div>
    </>
  )
}
