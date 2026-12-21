'use client'

import * as React from 'react'
import useSWR from 'swr'
import { Plus, RectangleHorizontal, RectangleVertical, Square } from 'lucide-react'
import { api } from '@/lib/api'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import * as Dialog from '@radix-ui/react-dialog'
import { useViewStore, type AspectRatio } from '@/stores/view-store'

interface Thumbnail {
  id: string
  url: string
  is_active: boolean
}

/** Upload and choose covers without issuing a direct storage PUT. */
export function ThumbnailHistory({ assetId, currentUrl, onChanged }: { assetId: string; currentUrl?: string | null; onChanged?: (url: string) => void }) {
  const t = useTranslations('video')
  const path = `/hls-ingest/assets/${assetId}/thumbnail`
  const { data, error, mutate } = useSWR<{ thumbnails: Thumbnail[] }>(
    `${path}/history`, (url: string) => api.get<{ thumbnails: Thumbnail[] }>(url),
  )
  const [saving, setSaving] = React.useState(false)
  const [message, setMessage] = React.useState('')
  const [pending, setPending] = React.useState<File | null>(null)
  const [preview, setPreview] = React.useState<string | null>(null)
  const [image, setImage] = React.useState<HTMLImageElement | null>(null)
  const [zoom, setZoom] = React.useState(1)
  const [x, setX] = React.useState(50)
  const [y, setY] = React.useState(50)
  const aspectRatio = useViewStore((state) => state.aspectRatio)
  const [guide, setGuide] = React.useState<AspectRatio>('landscape')
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const hasActive = data?.thumbnails.some((item) => item.is_active) ?? false

  React.useEffect(() => {
    if (!pending) {
      setPreview(null)
      return
    }
    const url = URL.createObjectURL(pending)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [pending])

  React.useEffect(() => {
    if (!image || !canvasRef.current) return
    const canvas = canvasRef.current
    const context = canvas.getContext('2d')
    if (!context) return
    const width = Math.min(image.naturalWidth, image.naturalHeight * 16 / 9) / zoom
    const height = width * 9 / 16
    context.drawImage(image, (image.naturalWidth - width) * x / 100, (image.naturalHeight - height) * y / 100, width, height, 0, 0, canvas.width, canvas.height)
  }, [image, zoom, x, y])

  async function activate(id: string) {
    if (saving) return
    setSaving(true)
    setMessage('')
    try {
      await api.post(`${path}/activate`, { thumbnail_id: id })
      const history = await mutate()
      const active = history?.thumbnails.find((item) => item.is_active)
      if (active) onChanged?.(active.url)
    } catch {
      setMessage('coverFailed')
    } finally {
      setSaving(false)
    }
  }

  function choose(file?: File) {
    if (!file || saving) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      setPending(null)
      setMessage('coverInvalid')
      return
    }
    setMessage('')
    setImage(null)
    setZoom(1)
    setX(50)
    setY(50)
    setGuide(aspectRatio)
    setPending(file)
  }

  async function upload() {
    if (!pending || !image || !canvasRef.current || saving) return
    setSaving(true)
    setMessage('')
    try {
      const form = new FormData()
      const blob = await new Promise<Blob>((resolve, reject) => canvasRef.current!.toBlob((value) => value ? resolve(value) : reject(new Error('Unable to export image')), 'image/jpeg', 0.92))
      form.append('file', blob, 'cover.jpg')
      await api.upload(`${path}/upload`, form)
      const history = await mutate()
      setPending(null)
      const active = history?.thumbnails.find((item) => item.is_active)
      if (active) onChanged?.(active.url)
    } catch {
      setMessage('coverFailed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-label={t('covers')} className="space-y-3 border-t border-border pt-4">
      <h3 className="text-sm font-semibold text-text-primary">{t('covers')}</h3>
      {error && <p role="alert" className="text-xs text-status-error">{t('coversError')}</p>}
      {data && data.thumbnails.length === 0 && !currentUrl && <p className="text-xs text-text-tertiary">{t('coversEmpty')}</p>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(110px,150px))] gap-2">
        <div className="relative">
          <label className="block cursor-pointer rounded-md focus-within:outline-2 focus-within:outline-accent">
          <span aria-hidden="true"
            className="flex aspect-video w-full items-center justify-center rounded-md border-2 border-dashed border-border text-text-tertiary">
            <Plus aria-hidden="true" className="h-6 w-6" />
          </span>
          <input type="file" aria-label={t('addCover')} accept="image/jpeg,image/png,image/webp" disabled={saving} className="sr-only" onChange={(event) => { choose(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} />
          </label>
        </div>
        {currentUrl && !hasActive && (
          <div className="relative overflow-hidden rounded-md border-2 border-accent">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={currentUrl} alt={t('currentCoverImage')} className="aspect-video w-full object-cover" />
          </div>
        )}
        {data?.thumbnails.map((item) => (
          <button key={item.id} type="button" aria-label={item.is_active ? t('currentCover') : t('activateCover')}
            aria-pressed={item.is_active} disabled={saving || item.is_active} onClick={() => void activate(item.id)}
            className="relative overflow-hidden rounded-md border-2 border-border focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default aria-pressed:border-accent">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={item.url} alt="" className="aspect-video w-full object-cover" />
          </button>
        ))}
      </div>
      <Dialog.Root open={!!pending} onOpenChange={(open) => { if (!open && !saving) { setPending(null); setImage(null); setMessage('') } }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm" />
          <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-bg-secondary p-5 shadow-xl">
            <Dialog.Title className="text-lg font-semibold text-text-primary">{t('coverPreview')}</Dialog.Title>
            {preview && <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={preview} alt="" className="hidden" onLoad={(event) => setImage(event.currentTarget)} onError={() => setMessage('coverInvalid')} />
            </>}
            <div role="group" aria-label={t('coverGuideLabel')} className="mt-4 grid w-full grid-cols-3 overflow-hidden rounded-md border border-border">
              {([
                ['landscape', RectangleHorizontal, 'coverGuideLandscape'],
                ['square', Square, 'coverGuideSquare'],
                ['portrait', RectangleVertical, 'coverGuidePortrait'],
              ] as const).map(([ratio, Icon, label]) => (
                <button key={ratio} type="button" aria-pressed={guide === ratio} onClick={() => setGuide(ratio)} className="flex min-w-0 items-center justify-center gap-1 border-border px-1 py-2 text-xs text-text-primary transition-colors [&:not(:first-child)]:border-l hover:bg-bg-hover aria-pressed:bg-accent aria-pressed:text-text-inverse focus-visible:outline-2 focus-visible:outline-accent">
                  <Icon aria-hidden="true" className="h-4 w-4 shrink-0" /><span className="truncate">{t(label)}</span>
                </button>
              ))}
            </div>
            <div className="relative mt-4 aspect-video overflow-hidden bg-bg-tertiary">
              <canvas ref={canvasRef} width={1280} height={720} role="img" aria-label={t('coverPreview')} className="h-full w-full" />
              <div aria-hidden="true" data-testid={`cover-guide-${guide}`} className={`pointer-events-none absolute ${guide === 'landscape' ? 'inset-0' : `left-1/2 top-0 h-full -translate-x-1/2 ${guide === 'square' ? 'w-[56.25%]' : 'w-[42.1875%]'} shadow-[0_0_0_999px_rgba(0,0,0,0.55)]`}`}>
                <div className="absolute inset-0 drop-shadow-[0_1px_2px_rgba(0,0,0,1)]">
                  <span className="absolute left-0 top-0 h-5 w-5 rounded-tl-sm border-l-[3px] border-t-[3px] border-white" />
                  <span className="absolute right-0 top-0 h-5 w-5 rounded-tr-sm border-r-[3px] border-t-[3px] border-white" />
                  <span className="absolute bottom-0 left-0 h-5 w-5 rounded-bl-sm border-b-[3px] border-l-[3px] border-white" />
                  <span className="absolute bottom-0 right-0 h-5 w-5 rounded-br-sm border-b-[3px] border-r-[3px] border-white" />
                </div>
              </div>
            </div>
            <div className="mt-4 space-y-3">
              {([[t('coverZoom'), zoom, setZoom, 1, 3, 0.1], [t('coverHorizontal'), x, setX, 0, 100, 1], [t('coverVertical'), y, setY, 0, 100, 1]] as const).map(([label, value, setValue, min, max, step]) => (
                <label key={label} className="block text-sm text-text-primary">{label}<input type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={!image || saving} onChange={(event) => setValue(Number(event.target.value))} className="mt-1 block w-full accent-accent" /></label>
              ))}
            </div>
            {message && <p role="status" className="mt-3 text-sm text-status-error">{t(message)}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => { setPending(null); setImage(null); setMessage('') }}>{t('cancelCover')}</Button>
              <Button type="button" size="sm" disabled={saving || !image} onClick={() => void upload()}>{saving ? t('coverSaving') : t('saveCover')}</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {message && !pending && <p role="status" className="text-xs text-text-secondary">{t(message)}</p>}
    </section>
  )
}
