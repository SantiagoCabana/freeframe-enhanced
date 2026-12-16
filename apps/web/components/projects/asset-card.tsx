'use client'

import * as React from 'react'
import { useTranslations } from 'next-intl'
import { Film, Music, Image as ImageIcon, Images, MoreHorizontal, Check } from 'lucide-react'
import { cn, formatRelativeTime, formatBytes } from '@/lib/utils'
import type { Asset, AssetResponse, AssetType, DownloadOption, User } from '@/types'
import { ContextMenuArea, DotsMenu } from '@/components/shared/item-menu'
import { CommentCountBadge } from '@/components/shared/comment-count-badge'
import { Avatar } from '@/components/shared/avatar'
import { AssetMenuItems } from './menus/asset-menu'
import type { AspectRatio, ThumbnailScale, TitleLines } from '@/stores/view-store'

const assetTypeIcons: Record<AssetType, React.ElementType> = {
  video: Film,
  audio: Music,
  image: ImageIcon,
  image_carousel: Images,
}

export const aspectMap = {
  landscape: 'aspect-video',
  square: 'aspect-square',
  portrait: 'aspect-[3/4]',
}

interface AssetCardProps {
  asset: Asset
  projectId: string
  versionCount?: number
  assignee?: User | null
  authorName?: string
  author?: User
  thumbnailUrl?: string | null
  commentCount?: number
  duration?: number | null
  dateLabel?: string
  selected?: boolean
  onSelect?: (e: React.MouseEvent) => void
  onDragStart?: (e: React.DragEvent) => void
  onShare?: () => void
  /** `rendition` is a DownloadOption id; left out, the server picks. */
  onDownload?: (rendition?: string) => void
  /** With this, Download opens a submenu of what the asset can be downloaded as. */
  loadDownloadOptions?: () => Promise<DownloadOption[] | null>
  onRename?: () => void
  onDelete?: () => void
  /** Shown on right-click instead of the asset's own menu: the grid passes the
   *  selection's menu when this asset is one of several selected. */
  contextMenu?: React.ReactNode
  fileSize?: number | null
  // Appearance settings
  showInfo?: boolean
  showFileSize?: boolean
  showUploader?: boolean
  titleLines?: TitleLines
  aspectRatio?: AspectRatio
  thumbnailScale?: ThumbnailScale
  className?: string
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  if (m >= 60) {
    const h = Math.floor(m / 60)
    const rm = m % 60
    return `${h}:${String(rm).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function AssetCard({
  asset,
  projectId,
  versionCount = 1,
  assignee,
  authorName,
  author,
  thumbnailUrl,
  commentCount,
  duration,
  dateLabel,
  selected = false,
  onSelect,
  onDragStart,
  onShare,
  onDownload,
  loadDownloadOptions,
  onRename,
  onDelete,
  contextMenu,
  fileSize,
  showInfo = true,
  showFileSize = true,
  showUploader = true,
  titleLines = '1',
  aspectRatio = 'landscape',
  thumbnailScale = 'fit',
  className,
}: AssetCardProps) {
  const t = useTranslations('library')
  const videoDuration = duration ?? (asset as Partial<AssetResponse>).latest_version?.files?.find((file) => file.duration_seconds != null)?.duration_seconds
  const TypeIcon = assetTypeIcons[asset.asset_type]
  const lineClamp = titleLines === '1' ? 'line-clamp-1' : titleLines === '2' ? 'line-clamp-2' : 'line-clamp-3'
  const [imgError, setImgError] = React.useState(false)

  const menuItems = (
    <AssetMenuItems
      asset={asset}
      onShare={onShare}
      onDownload={onDownload}
      loadDownloadOptions={loadDownloadOptions}
      onRename={onRename}
      onDelete={onDelete}
    />
  )

  return (
    // Right-click works with or without the info row, which is where ⋯ lives.
    <ContextMenuArea items={contextMenu ?? menuItems}>
    <div
      draggable
      onDragStart={onDragStart}
      className={cn(
        'group flex flex-col overflow-hidden rounded-lg bg-bg-primary transition-colors duration-150 cursor-pointer',
        'border-2',
        selected
          ? 'border-accent bg-accent/5 shadow-lg shadow-accent/10'
          : 'border-transparent [@media(hover:hover)]:hover:bg-bg-hover',
        className,
      )}
    >
      {/* Thumbnail area */}
      <div className={cn(
        'relative flex w-full items-center justify-center overflow-hidden rounded-lg bg-bg-tertiary',
        aspectMap[aspectRatio],
      )}>
        {thumbnailUrl && !imgError ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumbnailUrl}
            alt={asset.name}
            onError={() => setImgError(true)}
            className={cn(
              'absolute inset-0 h-full w-full',
              thumbnailScale === 'fill' ? 'object-cover' : 'object-contain',
            )}
          />
        ) : (
          <div className="flex items-center justify-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-bg-hover text-text-secondary">
              <TypeIcon className="h-7 w-7" />
            </div>
          </div>
        )}

        {/* Selection checkbox — top-left */}
        {onSelect && (
          <button
            aria-label={t(selected ? 'deselect' : 'select', { name: asset.name })}
            aria-pressed={selected}
            onClick={(e) => { e.stopPropagation(); onSelect(e) }}
            className={cn(
              'absolute top-2 left-2 h-5 w-5 rounded flex items-center justify-center transition-all',
              selected
                ? 'bg-accent text-white'
                : 'bg-black/40 text-white/60 [@media(hover:hover)]:text-transparent [@media(hover:hover)]:group-hover:text-white/60 backdrop-blur-sm',
            )}
          >
            <Check className="h-3.5 w-3.5" />
          </button>
        )}

        {/* Duration badge — bottom-right (for video/audio) */}
        {videoDuration != null && Number.isFinite(videoDuration) && videoDuration > 0 && (
          <span className="absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-2xs font-medium text-white tabular-nums backdrop-blur-sm">
            {formatDuration(videoDuration)}
          </span>
        )}

        {/* Comment count badge — bottom-left, as in a share link's grid */}
        <CommentCountBadge count={commentCount} />
      </div>

      {/* Info section */}
      {showInfo && (
        <div className="relative px-2 py-2 pr-10">
          {/* Title + context menu */}
          <div>
            <p className={cn('text-sm font-medium text-text-primary leading-tight', lineClamp)}>
              {asset.name}
            </p>
            <DotsMenu items={menuItems}>
              <button
                aria-label={t('menu', { name: asset.name })}
                onClick={(e) => e.stopPropagation()}
                className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded text-text-tertiary hover:bg-bg-secondary hover:text-text-primary focus-visible:outline-2 focus-visible:outline-accent transition-colors"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </DotsMenu>
          </div>

          {/* Author + date + file size row */}
          <div className="mt-1 flex min-w-0 items-center gap-1.5 text-2xs text-text-tertiary">
            {showUploader && (author?.name || authorName) && <Avatar src={author?.avatar_url} color={author?.avatar_color} name={author?.name || authorName} size="sm" className="h-5 w-5" />}
            <p className="min-w-0 truncate">
              {showUploader && (author?.name || authorName) && <span>{author?.name || authorName} &bull; </span>}
              {dateLabel ?? formatRelativeTime(asset.created_at)}
              {showFileSize && fileSize ? <span> &bull; {formatBytes(fileSize)}</span> : null}
            </p>
          </div>
        </div>
      )}
    </div>
    </ContextMenuArea>
  )
}
