'use client'

import * as React from 'react'
import { MoreHorizontal, Pencil } from 'lucide-react'
import { mutate } from 'swr'
import { api } from '@/lib/api'
import { NameDialog } from '@/components/projects/name-dialog'
import { DotsMenu, MenuAction } from '@/components/shared/item-menu'

export function AssetTitleEditor({ assetId, name, onSaved }: { assetId: string; name: string; onSaved: (name: string) => void }) {
  const [open, setOpen] = React.useState(false)
  const [message, setMessage] = React.useState('')

  async function rename(next: string) {
    if (next === name) return
    setMessage('')
    try {
      await api.patch(`/assets/${assetId}`, { name: next })
      onSaved(next)
      void mutate((key) => typeof key === 'string' && (key === `/assets/${assetId}` || key.includes('/assets?')))
      setMessage('Nombre guardado.')
    } catch {
      setMessage('No se pudo guardar el nombre. Inténtalo de nuevo.')
    }
  }

  return (
    <>
      <DotsMenu items={<MenuAction icon={Pencil} onSelect={() => setOpen(true)}>Renombrar</MenuAction>}>
        <button type="button" aria-label={`Opciones de ${name}`} className="flex h-8 w-8 items-center justify-center rounded-md text-text-secondary hover:bg-bg-hover focus-visible:outline-2 focus-visible:outline-accent">
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </DotsMenu>
      <NameDialog open={open} onOpenChange={setOpen} title="Renombrar video" description="Nombre en FreeFrame" defaultValue={name} submitLabel="Guardar" onSubmit={(next) => void rename(next)} />
      {message && <span role="status" className="max-w-40 text-xs text-text-secondary">{message}</span>}
    </>
  )
}
