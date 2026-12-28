'use client'

import React, { useState, useCallback } from 'react'
import {
  ChevronRight,
  FolderOpen,
  Folder as FolderIcon,
  Plus,
  Trash2,
  MoreHorizontal,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { ContextMenuArea, DotsMenu } from '@/components/shared/item-menu'
import { FolderMenuItems } from './menus/folder-menu'
import type { FolderTreeNode } from '@/types'
import { carriesFiles } from '@/lib/drag'

interface FolderTreeProps {
  tree: FolderTreeNode[]
  projectName: string
  currentFolderId: string | null // null = root
  showTrash: boolean
  onSelectFolder: (folderId: string | null) => void
  onShowTrash: () => void
  /** New Subfolder in a folder's menu. Absent = not offered. */
  onCreateFolder?: (name: string, parentId: string | null) => Promise<void>
  onRenameFolder: (folderId: string, name: string) => Promise<void>
  onDeleteFolder: (folderId: string) => Promise<void>
  /** Create Share Link in a folder's menu. Absent = not offered. */
  onShareFolder?: (folderId: string, folderName: string) => void
  // Drag-drop targets
  onDropItems?: (targetFolderId: string | null, assetIds: string[], folderIds: string[]) => void
}

/** Moving assets and folders onto a row. Files are refused: uploads happen in the desktop app. */
function useRowItemDrag(onDropItems: (assetIds: string[], folderIds: string[]) => void) {
  const [isDragOver, setIsDragOver] = useState(false)

  const onDragOver = useCallback((e: React.DragEvent) => {
    // Prevented even when refused, or the browser opens the dropped file in the tab.
    e.preventDefault()
    if (carriesFiles(e)) {
      e.dataTransfer.dropEffect = 'none'
      return
    }
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    setIsDragOver(true)
  }, [])

  const onDragLeave = useCallback(() => setIsDragOver(false), [])

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      if (carriesFiles(e)) return
      e.stopPropagation()
      setIsDragOver(false)
      try {
        const data = JSON.parse(e.dataTransfer.getData('application/json'))
        onDropItems(data.assetIds ?? [], data.folderIds ?? [])
      } catch {
        // ignore
      }
    },
    [onDropItems],
  )

  return { isDragOver, dragHandlers: { onDragOver, onDragLeave, onDrop } }
}

interface FolderNodeProps {
  node: FolderTreeNode
  depth: number
  currentFolderId: string | null
  onSelectFolder: (folderId: string | null) => void
  onCreateFolder?: (name: string, parentId: string | null) => Promise<void>
  onRenameFolder: (folderId: string, name: string) => Promise<void>
  onDeleteFolder: (folderId: string) => Promise<void>
  onShareFolder?: (folderId: string, folderName: string) => void
  onDropItems?: (targetFolderId: string | null, assetIds: string[], folderIds: string[]) => void
}

function FolderNode({
  node,
  depth,
  currentFolderId,
  onSelectFolder,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onShareFolder,
  onDropItems,
}: FolderNodeProps) {
  const [expanded, setExpanded] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [renameName, setRenameName] = useState(node.name)
  const isActive = currentFolderId === node.id

  const hasChildren = node.children.length > 0

  const handleClick = useCallback(() => {
    onSelectFolder(node.id)
    if (hasChildren) setExpanded((p) => !p)
  }, [node.id, hasChildren, onSelectFolder])

  const handleRename = useCallback(async () => {
    if (renameName.trim() && renameName !== node.name) {
      await onRenameFolder(node.id, renameName.trim())
    }
    setRenaming(false)
  }, [renameName, node.id, node.name, onRenameFolder])

  const { isDragOver, dragHandlers } = useRowItemDrag(
    useCallback(
      (assetIds: string[], folderIds: string[]) => onDropItems?.(node.id, assetIds, folderIds),
      [onDropItems, node.id],
    ),
  )

  // The same items for the ⋯ button and right-click. Rename stays inline here,
  // where the grid asks in a dialog.
  const menuItems = (
    <FolderMenuItems
      onShare={onShareFolder ? () => onShareFolder(node.id, node.name) : undefined}
      onNewSubfolder={onCreateFolder ? () => onCreateFolder('', node.id) : undefined}
      // Runs once the menu has closed (see item-menu), so the field that
      // appears keeps focus: blur would end the rename.
      onRename={() => {
        setRenameName(node.name)
        setRenaming(true)
      }}
      onDelete={async () => {
        if (confirm(`Delete folder "${node.name}" and all its contents?`)) {
          await onDeleteFolder(node.id)
        }
      }}
    />
  )

  return (
    <div>
      {/* Right-click opens the folder's menu; while renaming, the input gets
          the browser's own menu back. */}
      <ContextMenuArea items={menuItems} disabled={renaming}>
      <div
        className={cn(
          'group flex items-center gap-1 px-2 py-1 rounded-md text-[13px] cursor-pointer transition-colors',
          isActive
            ? 'bg-accent/10 text-accent font-medium'
            : 'text-text-secondary hover:text-text-primary hover:bg-bg-hover',
          isDragOver && 'ring-2 ring-accent/50 bg-accent/5',
        )}
        style={{ paddingLeft: `${8 + depth * 16}px` }}
        onClick={handleClick}
        {...dragHandlers}
      >
        {/* Expand chevron */}
        <span className={cn('shrink-0 transition-transform', expanded && 'rotate-90')}>
          {hasChildren ? (
            <ChevronRight className="h-3 w-3" />
          ) : (
            <span className="w-3" />
          )}
        </span>

        {/* Icon */}
        {isActive || expanded ? (
          <FolderOpen className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <FolderIcon className="h-3.5 w-3.5 shrink-0" />
        )}

        {/* Name */}
        {renaming ? (
          <input
            className="flex-1 min-w-0 bg-transparent border-b border-accent outline-none text-[13px] text-text-primary px-0.5"
            value={renameName}
            onChange={(e) => setRenameName(e.target.value)}
            onBlur={handleRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleRename()
              if (e.key === 'Escape') setRenaming(false)
            }}
            autoFocus
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <span className="truncate flex-1 min-w-0">{node.name}</span>
        )}

        {/* Item count */}
        {node.item_count > 0 && !renaming && (
          <span className="text-[10px] text-text-tertiary shrink-0">{node.item_count}</span>
        )}

        {/* Menu button */}
        <DotsMenu items={menuItems}>
          <button
            aria-label={`${node.name} menu`}
            className="opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100 shrink-0 h-5 w-5 flex items-center justify-center rounded hover:bg-bg-hover transition-opacity"
            // Opening the menu is not a click on the folder.
            onClick={(e) => e.stopPropagation()}
          >
            <MoreHorizontal className="h-3 w-3" />
          </button>
        </DotsMenu>
      </div>
      </ContextMenuArea>

      {/* Children */}
      {expanded && hasChildren && (
        <div>
          {node.children.map((child) => (
            <FolderNode
              key={child.id}
              node={child}
              depth={depth + 1}
              currentFolderId={currentFolderId}
              onSelectFolder={onSelectFolder}
              onCreateFolder={onCreateFolder}
              onRenameFolder={onRenameFolder}
              onDeleteFolder={onDeleteFolder}
              onShareFolder={onShareFolder}
              onDropItems={onDropItems}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function FolderTree({
  tree,
  projectName,
  currentFolderId,
  showTrash,
  onSelectFolder,
  onShowTrash,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onShareFolder,
  onDropItems,
}: FolderTreeProps) {
  // `null` as the drop target is the project root.
  const { isDragOver: isDragOverRoot, dragHandlers: rootDragHandlers } = useRowItemDrag(
    useCallback(
      (assetIds: string[], folderIds: string[]) => onDropItems?.(null, assetIds, folderIds),
      [onDropItems],
    ),
  )

  return (
    <div className="space-y-0.5">
      {/* Project root */}
      <div
        className={cn(
          'flex items-center gap-2 px-2 py-1.5 rounded-md text-[13px] cursor-pointer transition-colors',
          currentFolderId === null && !showTrash
            ? 'bg-accent/10 text-accent font-medium'
            : 'text-text-secondary hover:text-text-primary hover:bg-bg-hover',
          isDragOverRoot && 'ring-2 ring-accent/50 bg-accent/5',
        )}
        onClick={() => onSelectFolder(null)}
        {...rootDragHandlers}
      >
        <FolderOpen className="h-4 w-4 shrink-0" />
        <span className="truncate">{projectName}</span>
      </div>

      {/* Folder tree */}
      {tree.map((node) => (
        <FolderNode
          key={node.id}
          node={node}
          depth={1}
          currentFolderId={currentFolderId}
          onSelectFolder={onSelectFolder}
          onCreateFolder={onCreateFolder}
          onRenameFolder={onRenameFolder}
          onDeleteFolder={onDeleteFolder}
          onShareFolder={onShareFolder}
          onDropItems={onDropItems}
        />
      ))}

      {/* Recently Deleted */}
      <div
        className={cn(
          'flex items-center gap-2 px-2 py-1 rounded-md text-[13px] cursor-pointer transition-colors mt-2',
          showTrash
            ? 'bg-accent/10 text-accent font-medium'
            : 'text-text-tertiary hover:text-text-secondary hover:bg-bg-hover',
        )}
        onClick={onShowTrash}
      >
        <Trash2 className="h-3.5 w-3.5 shrink-0" />
        <span>Recently Deleted</span>
      </div>
    </div>
  )
}
