'use client'

import { useTranslations } from 'next-intl'
import { SortPopoverView, type SortOption } from './sort-popover'
import { useProjectsViewStore, type ProjectSortKey } from '@/stores/projects-view-store'

/** Sort options for the Projects page — only the ones projects have. */
export function ProjectsSortPopover() {
  const t = useTranslations('library')
  const { sortKey, setSortKey, sortDirection, toggleSortDirection } = useProjectsViewStore()
  const projectSortOptions: SortOption<ProjectSortKey>[] = [
    { value: 'date', label: t('date'), directionLabels: { asc: t('oldest'), desc: t('newest') } },
    { value: 'name', label: t('name') },
  ]

  return (
    <SortPopoverView
      options={projectSortOptions}
      sortKey={sortKey}
      sortDirection={sortDirection}
      onSortKeyChange={setSortKey}
      onToggleDirection={toggleSortDirection}
    />
  )
}
