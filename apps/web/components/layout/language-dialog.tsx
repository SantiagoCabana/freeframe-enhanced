'use client'

import * as React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useAppLocale } from '@/components/shared/locale-provider'
import type { Locale } from '@/lib/locale'

export function LanguageDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations('language')
  const { locale, setLocale } = useAppLocale()
  const [query, setQuery] = React.useState('')
  const [failed, setFailed] = React.useState(false)
  const languages: { id: Locale; name: string; names: string }[] = [
    { id: 'es', name: 'Español', names: 'español espanol spanish' },
    { id: 'en', name: 'English', names: 'english inglés ingles' },
  ]
  const matches = languages.filter((item) => item.names.includes(query.toLocaleLowerCase().trim()))
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) { setQuery(''); setFailed(false) } onOpenChange(next) }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
      <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 flex h-80 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-border bg-bg-secondary p-5 shadow-xl">
        <Dialog.Title className="text-base font-semibold text-text-primary">{t('title')}</Dialog.Title>
        <Dialog.Close aria-label={t('close')} className="absolute right-4 top-4 text-text-tertiary hover:text-text-primary"><X className="h-4 w-4" /></Dialog.Close>
        <input aria-label={t('search')} placeholder={t('search')} value={query} onChange={(event) => setQuery(event.target.value)} className="mt-4 w-full rounded-md border border-border bg-bg-primary px-3 py-2 text-sm text-text-primary" />
        <div role="group" aria-label={t('title')} className="mt-3 min-h-0 flex-1 space-y-1 overflow-y-auto">
          {matches.map((item) => <button key={item.id} type="button" aria-pressed={locale === item.id} onClick={() => { if (setLocale(item.id)) onOpenChange(false); else setFailed(true) }} className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm text-text-primary hover:bg-bg-hover focus-visible:outline-2 focus-visible:outline-accent"><span>{item.name}</span>{locale === item.id && <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />}</button>)}
          {matches.length === 0 && <p className="px-3 py-2 text-sm text-text-secondary">{t('empty')}</p>}
        </div>
        {failed && <p role="alert" className="mt-3 text-sm text-status-error">{t('notSaved')}</p>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
