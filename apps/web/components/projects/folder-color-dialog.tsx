'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useTranslations } from 'next-intl'
import { Folder } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useFolderColorPreview } from '@/stores/folder-color-preview-store'

export function FolderColorDialog({ id, name, open, onOpenChange }: { id: string; name: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations('library')
  const color = useFolderColorPreview((state) => state.colors[id])
  const setColor = useFolderColorPreview((state) => state.setColor)
  const [draft, setDraft] = React.useState('#78909c')
  React.useEffect(() => { if (open) setDraft(color ?? '#78909c') }, [open, color])

  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay onClick={(event) => event.stopPropagation()} className="fixed inset-0 z-40 bg-black/50" />
      <Dialog.Content onClick={(event) => event.stopPropagation()} className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-bg-secondary p-5 shadow-xl">
        <Dialog.Title className="text-base font-semibold text-text-primary">{t('folderColorTitle', { name })}</Dialog.Title>
        <Dialog.Description className="mt-1 text-sm text-text-secondary">{t('folderColorPreviewNote')}</Dialog.Description>
        <div className="mt-4 flex aspect-video items-center justify-center rounded-lg" style={{ backgroundColor: draft }}>
          <Folder aria-hidden="true" className="h-14 w-14 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]" />
        </div>
        <label className="mt-4 flex items-center justify-between gap-3 text-sm text-text-primary">{t('folderColorLabel')}
          <input aria-label={t('folderColorLabel')} type="color" value={draft} onChange={(event) => setDraft(event.target.value)} className="h-10 w-16 cursor-pointer rounded border border-border bg-bg-primary p-1" />
        </label>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => { setColor(id, null); onOpenChange(false) }}>{t('folderColorAuto')}</Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => onOpenChange(false)}>{t('folderColorCancel')}</Button>
          <Button type="button" size="sm" onClick={() => { setColor(id, draft); onOpenChange(false) }}>{t('folderColorSave')}</Button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
