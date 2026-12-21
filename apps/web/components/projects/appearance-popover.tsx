'use client'

import * as React from 'react'
import { useTranslations } from 'next-intl'
import * as Popover from '@radix-ui/react-popover'
import {
  LayoutGrid, List, RectangleHorizontal, Square, RectangleVertical,
  SlidersHorizontal,
} from 'lucide-react'
import {
  SegmentRow,
  SelectRow,
  ToggleRow as BaseToggleRow,
} from '@/components/ui/setting-controls'
import {
  useViewStore,
  type ViewLayout, type CardSize, type AspectRatio,
  type ThumbnailScale, type TitleLines,
} from '@/stores/view-store'

// ─── Rows ───────────────────────────────────────────────────────────────────
// The controls live in components/ui/setting-controls, shared with a share
// link's Appearance block. Both use the current theme.

export function ToggleRow(props: Omit<React.ComponentProps<typeof BaseToggleRow>, 'tone'>) {
  return <BaseToggleRow {...props} tone="surface" />
}

export function LayoutRow({ value, onChange }: { value: ViewLayout; onChange: (v: ViewLayout) => void }) {
  const t = useTranslations('library')
  return (
    <SegmentRow<ViewLayout>
      label={t('layout')}
      tone="surface"
      options={[
        { value: 'grid', icon: <LayoutGrid className="h-3.5 w-3.5" />, ariaLabel: t('grid') },
        { value: 'list', icon: <List className="h-3.5 w-3.5" />, ariaLabel: t('list') },
      ]}
      value={value}
      onChange={onChange}
    />
  )
}

export function CardSizeRow({ value, onChange }: { value: CardSize; onChange: (v: CardSize) => void }) {
  const t = useTranslations('library')
  return (
    <SegmentRow<CardSize>
      label={t('cardSize')}
      tone="surface"
      options={[
        { value: 'S', label: 'S' },
        { value: 'M', label: 'M' },
        { value: 'L', label: 'L' },
      ]}
      value={value}
      onChange={onChange}
    />
  )
}

// ─── Popover frame ──────────────────────────────────────────────────────────

export function AppearancePopoverFrame({ children }: { children: React.ReactNode }) {
  const t = useTranslations('library')
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-sm text-text-secondary hover:text-text-primary hover:bg-white/5 transition-colors">
          <SlidersHorizontal className="h-4 w-4" />
          {t('appearance')}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="z-50 max-h-[min(32rem,80dvh)] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-border bg-bg-elevated shadow-2xl p-4 space-y-4
            data-[state=open]:animate-in data-[state=closed]:animate-out
            data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0
            data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

// ─── Main popover ───────────────────────────────────────────────────────────

export function AppearancePopover() {
  const t = useTranslations('library')
  const {
    layout,
    aspectRatio, setAspectRatio,
    thumbnailScale, setThumbnailScale,
    titleLines, setTitleLines,
    showFileSize, setShowFileSize,
    showUploader, setShowUploader,
  } = useViewStore()

  return (
    <AppearancePopoverFrame>
      {/* Aspect Ratio — only in grid mode */}
      {layout === 'grid' && (
        <SegmentRow<AspectRatio>
          label={t('aspectRatio')}
          tone="surface"
          options={[
            { value: 'landscape', icon: <RectangleHorizontal className="h-3.5 w-3.5" />, ariaLabel: t('landscape') },
            { value: 'square', icon: <Square className="h-3.5 w-3.5" />, ariaLabel: t('square') },
            { value: 'portrait', icon: <RectangleVertical className="h-3.5 w-3.5" />, ariaLabel: t('portrait') },
          ]}
          value={aspectRatio}
          onChange={setAspectRatio}
        />
      )}

      {/* Thumbnail Scale — only in grid mode */}
      {layout === 'grid' && (
        <SegmentRow<ThumbnailScale>
          label={t('thumbnailScale')}
          tone="surface"
          options={[
            { value: 'fit', label: t('fit') },
            { value: 'fill', label: t('fill') },
          ]}
          value={thumbnailScale}
          onChange={setThumbnailScale}
        />
      )}

      {/* Titles */}
        <SelectRow<TitleLines>
          label={t('titles')}
          tone="surface"
          value={titleLines}
          options={[
            { value: '1', label: t('lines', { count: 1 }) },
            { value: '2', label: t('lines', { count: 2 }) },
            { value: '3', label: t('lines', { count: 3 }) },
          ]}
          onChange={setTitleLines}
        />

      {/* Fields section */}
      <div className="pt-1 border-t border-border">
        <p className="text-[10px] font-semibold text-text-tertiary uppercase tracking-wider mb-2.5">{t('fields')}</p>
        <div className="space-y-3">
          <ToggleRow label={t('fileSize')} checked={showFileSize} onCheckedChange={setShowFileSize} />
          <ToggleRow label={t('uploadedBy')} checked={showUploader} onCheckedChange={setShowUploader} />
        </div>
      </div>
    </AppearancePopoverFrame>
  )
}
