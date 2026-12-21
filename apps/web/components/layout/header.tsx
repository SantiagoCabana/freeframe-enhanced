'use client'

import * as React from 'react'
import { usePathname } from 'next/navigation'
import { Search, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useBreadcrumbStore } from '@/stores/breadcrumb-store'
import { useTranslations } from 'next-intl'
import { NotificationButton } from './notification-button'

interface HeaderProps {
  onSearchOpen: () => void
}

/** Looks like a UUID (8-4-4-4-12 hex) */
function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
}

/**
 * Route path segments that are structural only and should not appear in the breadcrumb.
 * e.g. /projects/{id}/assets/{assetId} — "assets" is just a route prefix, not a meaningful label.
 */
const SKIP_SEGMENTS = new Set(['assets', 'collections'])

function buildBreadcrumbs(pathname: string, dynamicLabels: Record<string, string>, labels: Record<string, string>): { label: string; href: string }[] {
  const segments = pathname.split('/').filter(Boolean)
  const crumbs: { label: string; href: string }[] = []

  let path = ''
  for (const segment of segments) {
    path += `/${segment}`
    // Skip structural route segments
    if (SKIP_SEGMENTS.has(segment)) continue
    // Skip UUID segments that don't have a label registered
    if (isUuid(segment) && !dynamicLabels[segment]) continue
    const label =
      dynamicLabels[segment] ??
      labels[segment] ??
      segment.charAt(0).toUpperCase() + segment.slice(1).replace(/-/g, ' ')
    crumbs.push({ label, href: path })
  }

  return crumbs
}

export function Header({ onSearchOpen }: HeaderProps) {
  const t = useTranslations('navigation')
  const pathname = usePathname()
  const { labels, extraCrumbs } = useBreadcrumbStore()
  const urlCrumbs = buildBreadcrumbs(pathname, labels, { projects: t('projects'), notifications: t('notifications'), settings: t('settings'), new: t('new'), upload: t('upload') })
  const breadcrumbs = [...urlCrumbs, ...extraCrumbs.map((c) => ({ label: c.label, href: c.href ?? '' }))]

  return (
    <div className="sticky top-0 z-20 border-b border-border bg-bg-primary">
    <header className="flex h-14 items-center gap-4 px-4">
      <nav aria-label={t('breadcrumbs')} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap text-[13px]">
        {breadcrumbs.map((crumb, index) => (
          <React.Fragment key={`${crumb.href}-${index}`}>
            {index > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-text-tertiary" />}
            {index === breadcrumbs.length - 1 ? <span className="font-medium text-text-primary">{crumb.label}</span> : crumb.href ? <Link href={crumb.href} className="text-text-tertiary hover:text-text-secondary">{crumb.label}</Link> : <span className="text-text-tertiary">{crumb.label}</span>}
          </React.Fragment>
        ))}
      </nav>
      <button
        type="button"
        aria-label={t('search')}
        onClick={onSearchOpen}
        className="flex h-9 min-w-0 w-2/5 max-w-lg items-center gap-2 rounded-lg border border-border bg-bg-secondary px-3 text-left text-sm text-text-tertiary transition-colors hover:border-border-focus hover:text-text-primary focus-visible:outline-2 focus-visible:outline-accent"
      >
        <Search className="h-4 w-4 shrink-0" />
        <span className="truncate">{t('search')}</span>
        <kbd className="ml-auto hidden shrink-0 rounded border border-border px-1 text-[10px] sm:inline-flex">⌘ K</kbd>
      </button>
      <NotificationButton />
    </header>
    </div>
  )
}
