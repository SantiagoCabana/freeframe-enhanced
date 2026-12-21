'use client'

import * as React from 'react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { ThumbnailHistory } from './thumbnail-history'
import type { AssetResponse, AssetVersion } from '@/types'
import { useTranslations } from 'next-intl'

export function VideoDetails({ asset, version, canEdit, onThumbnailChanged }: { asset: AssetResponse; version: AssetVersion | null; canEdit: boolean; onThumbnailChanged?: (url: string) => void }) {
  const t = useTranslations('video')
  const [description, setDescription] = React.useState(asset.description ?? '')
  const [saved, setSaved] = React.useState(asset.description ?? '')
  const [busy, setBusy] = React.useState(false)
  const [message, setMessage] = React.useState('')
  const file = version?.files?.[0]

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (busy || description === saved) return
    setBusy(true)
    setMessage('')
    try {
      await api.patch(`/assets/${asset.id}`, { description: description || null })
      setSaved(description)
      setMessage('saved')
    } catch {
      setMessage('saveFailed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label={t('details')} className="mx-auto w-full max-w-4xl space-y-6 px-4 py-6">
      <h2 className="text-xl font-semibold text-text-primary">{t('details')}</h2>
      <form onSubmit={save} className="space-y-2">
        <label htmlFor="video-description" className="text-sm font-medium text-text-primary">{t('description')}</label>
        <textarea id="video-description" value={description} onChange={(event) => setDescription(event.target.value)}
          disabled={!canEdit || busy} rows={3} maxLength={5000}
          className="block w-full resize-y rounded-md border border-border bg-bg-secondary p-3 text-sm text-text-primary focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-70" />
        {canEdit && <Button type="submit" size="sm" disabled={busy || description === saved}>{t('save')}</Button>}
        {message && <p role="status" className="text-xs text-text-secondary">{t(message)}</p>}
      </form>
      {asset.asset_type === 'video' && canEdit && <ThumbnailHistory assetId={asset.id} currentUrl={asset.thumbnail_url} onChanged={onThumbnailChanged} />}
      {file && <div className="space-y-2 border-t border-border pt-4 text-sm text-text-secondary">
        <h3 className="font-semibold text-text-primary">{t('info')}</h3>
        {file.width && file.height && <p>{t('resolution')}: {file.width} × {file.height}</p>}
        {file.fps && <p>{t('fps')}: {file.fps}</p>}
      </div>}
    </section>
  )
}
