'use client'

import React, { useCallback, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Folder, Image as ImageIcon, MoreHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ContextMenuArea, DotsMenu } from '@/components/shared/item-menu'
import { useFolderMenu } from './menus/folder-menu'
import type { Folder as FolderType } from '@/types'
import { carriesFiles } from '@/lib/drag'
import type { AspectRatio } from '@/stores/view-store'
import { aspectMap } from './asset-card'
import { useFolderColorPreview } from '@/stores/folder-color-preview-store'

function ThumbCell({ url, className }: { url: string; className?: string }) {
  const [failed, setFailed] = React.useState(false)

  if (failed) {
    return (
      <div className={cn('overflow-hidden bg-bg-tertiary flex items-center justify-center', className)}>
        <ImageIcon className="h-6 w-6 text-text-tertiary/50" />
      </div>
    )
  }

  return (
    <div className={cn('relative min-h-0 overflow-hidden bg-bg-tertiary', className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className="absolute inset-0 h-full w-full object-cover"
      />
    </div>
  )
}

// The covers arrive with the folder listing; fetching each folder's assets here
// cost one request per card.
function FolderThumbnails({ urls, aspectRatio }: { urls: string[]; aspectRatio: AspectRatio }) {
  const thumbs = urls.slice(0, 3)

  if (thumbs.length === 0) {
    return (
      <div className={cn(aspectMap[aspectRatio], 'flex items-center justify-center bg-bg-tertiary rounded-lg')}>
        <Folder className="h-12 w-12 text-text-tertiary/50" />
      </div>
    )
  }

  return (
    <div className={cn(
      aspectMap[aspectRatio], 'rounded-lg overflow-hidden grid gap-px bg-bg-tertiary',
      thumbs.length === 1 && 'grid-cols-1',
      thumbs.length >= 2 && 'grid-cols-2',
    )}>
      {thumbs.map((url, i) => (
        <ThumbCell
          key={url.split('?')[0]}
          url={url}
          className={thumbs.length === 3 && i === 0 ? 'row-span-2' : undefined}
        />
      ))}
    </div>
  )
}

interface FolderCardProps {
  folder: FolderType
  aspectRatio?: AspectRatio
  selected?: boolean
  onSelect?: (e: React.MouseEvent) => void
  onRename?: (folderId: string, name: string) => Promise<void>
  onDelete?: (folderId: string) => Promise<void>
  onShare?: (folderId: string, folderName: string) => void
  /** New Subfolder in the menu, with this folder as the parent. */
  onNewSubfolder?: (parentId: string) => void
  /** Shown on right-click instead of the folder's own menu: the grid passes the
   *  selection's menu when this folder is one of several selected. */
  contextMenu?: React.ReactNode
  onDropItems?: (targetFolderId: string, assetIds: string[], folderIds: string[]) => void
  className?: string
  colorPreview?: boolean
}

export function FolderCard({
  folder,
  aspectRatio = 'landscape',
  selected,
  onSelect,
  onRename,
  onDelete,
  onShare,
  onNewSubfolder,
  contextMenu,
  onDropItems,
  className,
  colorPreview = true,
}: FolderCardProps) {
  const t = useTranslations('library')
  const [isDragOver, setIsDragOver] = useState(false)
  const color = useFolderColorPreview((state) => state.colors[folder.id])
  const { items: menuItems, dialogs: menuDialogs } = useFolderMenu(folder, {
    onShare,
    onNewSubfolder,
    onRename,
    onDelete,
    colorPreview,
  })

  // Draggable
  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      e.dataTransfer.setData(
        'application/json',
        JSON.stringify({ folderIds: [folder.id], assetIds: [] }),
      )
      e.dataTransfer.effectAllowed = 'move'
    },
    [folder.id],
  )

  // Drop target
  const handleDragOver = useCallback((e: React.DragEvent) => {
    // Files from the computer are not taken: uploads happen in the desktop app.
    // Refused explicitly, or the browser navigates the tab to the file.
    if (carriesFiles(e)) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'none'
      return
    }
    e.preventDefault()
    // Taken here: a card dragged by its thumbnail also lists `Files` in Chrome
    // and Safari, and the shell's refusal behind this would set `none` over the move.
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    setIsDragOver(true)
  }, [])

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      if (carriesFiles(e)) return
      e.stopPropagation()
      setIsDragOver(false)
      try {
        const data = JSON.parse(e.dataTransfer.getData('application/json'))
        // Don't allow dropping a folder onto itself
        if (data.folderIds?.includes(folder.id)) return
        onDropItems?.(folder.id, data.assetIds ?? [], data.folderIds ?? [])
      } catch {}
    },
    [folder.id, onDropItems],
  )

  return (
    <>
      <ContextMenuArea items={contextMenu ?? menuItems}>
      <div
        className={cn(
          'group relative cursor-pointer overflow-hidden rounded-lg border-2 border-transparent bg-bg-primary transition-colors hover:bg-bg-hover',
          selected && 'ring-2 ring-accent',
          isDragOver && 'ring-2 ring-accent/50 bg-accent/5',
          className,
        )}
        draggable
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={handleDrop}
        onClick={onSelect}
      >
        {/* Folder thumbnail preview */}
        {color ? <div data-testid="folder-color-preview" className={cn(aspectMap[aspectRatio], 'flex items-center justify-center rounded-lg')} style={{ backgroundColor: color }}><Folder aria-hidden="true" className="h-12 w-12 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]" /></div> : <FolderThumbnails urls={folder.thumbnail_urls ?? []} aspectRatio={aspectRatio} />}

        {/* Info */}
        <div className="relative px-2 py-2 pr-10">
          <div>
            <p className="text-sm font-medium text-text-primary truncate">{folder.name}</p>
            {menuItems && (
              <DotsMenu items={menuItems}>
                <button
                  aria-label={t('menu', { name: folder.name })}
                  className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded text-text-tertiary transition-colors hover:bg-bg-secondary hover:text-text-primary focus-visible:outline-2 focus-visible:outline-accent"
                  // Opening the menu is not a click on the folder.
                  onClick={(e) => e.stopPropagation()}
                >
                  <MoreHorizontal className="h-3.5 w-3.5 text-text-tertiary" />
                </button>
              </DotsMenu>
            )}
          </div>
          <p className="mt-1 text-2xs text-text-tertiary">
            {t('itemCount', { count: folder.item_count })}
          </p>
        </div>
      </div>
      </ContextMenuArea>

      {menuDialogs}
    </>
  )
}
