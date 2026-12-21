'use client'

import * as React from 'react'
import { useTranslations } from 'next-intl'
import { Download } from 'lucide-react'
import { cn } from '@/lib/utils'

const RELEASES = 'https://github.com/SantiagoCabana/freeframe-enhanced/releases'

export const DESKTOP_DOWNLOADS = {
  windows: `${RELEASES}/latest/download/FreeFrame-Desktop.exe`,
  linux: `${RELEASES}/latest/download/FreeFrame-Desktop.AppImage`,
  other: `${RELEASES}/latest`,
} as const

export type DesktopPlatform = keyof typeof DESKTOP_DOWNLOADS

export function detectDesktopPlatform(nav: { userAgent?: string; platform?: string } | undefined): DesktopPlatform {
  const text = `${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`.toLowerCase()
  if (text.includes('android') || text.includes('cros')) return 'other'
  if (text.includes('win')) return 'windows'
  if (text.includes('linux')) return 'linux'
  return 'other'
}

export function DesktopAppDownload({ collapsed }: { collapsed: boolean }) {
  const t = useTranslations('navigation')
  // Decided after mount: the server cannot know the visitor's system, and a
  // different first render would not match the markup it sent.
  const [platform, setPlatform] = React.useState<DesktopPlatform>('other')
  React.useEffect(() => {
    setPlatform(detectDesktopPlatform(typeof navigator === 'undefined' ? undefined : navigator))
  }, [])

  const label = t('downloadApp')
  const detail = platform === 'windows' ? t('downloadAppWindows') : platform === 'linux' ? t('downloadAppLinux') : t('downloadAppOther')

  return (
    <a
      href={DESKTOP_DOWNLOADS[platform]}
      target={platform === 'other' ? '_blank' : undefined}
      rel="noopener noreferrer"
      data-platform={platform}
      className={cn(
        'flex w-full items-center rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors',
        collapsed ? 'justify-center h-9 w-9 mx-auto' : 'gap-2.5 px-2.5 h-9',
      )}
      title={collapsed ? `${label} · ${detail}` : detail}
      aria-label={`${label} (${detail})`}
    >
      <Download className="h-[18px] w-[18px] shrink-0" strokeWidth={1.5} />
      {!collapsed && <span className="text-[13px] truncate">{label}</span>}
    </a>
  )
}
