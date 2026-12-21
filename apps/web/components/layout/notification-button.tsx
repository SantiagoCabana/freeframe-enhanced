'use client'

import * as React from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Bell } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useNotificationStore } from '@/stores/notification-store'
import { NotificationItem } from './notification-drawer'
import { api, ApiError } from '@/lib/api'
import { formatRelativeTime } from '@/lib/utils'

type PersonalActivity = { id: string; action: 'thumbnail_changed' | 'asset_updated' | 'asset_deleted'; asset_name: string | null; created_at: string }

export function NotificationButton() {
  const t = useTranslations('navigation')
  const { unreadCount, notifications, isLoading, fetchNotifications } = useNotificationStore()
  const [notificationsOpen, setNotificationsOpen] = React.useState(false)
  const [activity, setActivity] = React.useState<PersonalActivity[]>([])
  const [activityError, setActivityError] = React.useState<'activityUnavailable' | 'activityError' | null>(null)
  const [activityLoading, setActivityLoading] = React.useState(false)

  async function loadActivity() {
    setActivityLoading(true)
    setActivityError(null)
    try { setActivity(await api.get<PersonalActivity[]>('/me/activity')) }
    catch (error) { setActivity([]); setActivityError(error instanceof ApiError && error.status === 404 ? 'activityUnavailable' : 'activityError') }
    finally { setActivityLoading(false) }
  }
  const entries = [
    ...notifications.map((value) => ({ kind: 'notification' as const, value })),
    ...activity.map((value) => ({ kind: 'activity' as const, value })),
  ].sort((a, b) => Date.parse(b.value.created_at) - Date.parse(a.value.created_at))

  return (
      <Popover.Root open={notificationsOpen} onOpenChange={(open) => { setNotificationsOpen(open); if (open) { void fetchNotifications(); void loadActivity() } }}>
        <Popover.Trigger asChild>
          <button type="button" aria-label={t('notifications')} title={t('notifications')} className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-text-secondary hover:bg-bg-hover hover:text-text-primary focus-visible:outline-2 focus-visible:outline-accent">
            <Bell className="h-5 w-5" aria-hidden="true" />
            {unreadCount > 0 && <span aria-hidden="true" className="absolute right-1 top-1 h-2.5 w-2.5 rounded-full border-2 border-bg-primary bg-accent" />}
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={8} aria-label={t('activity')} className="z-50 flex h-[min(40rem,80vh)] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-bg-primary shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <h2 className="text-sm font-semibold text-text-primary">{t('activity')}</h2>
              <Popover.Close aria-label={t('closeActivity')} className="rounded-md px-2 py-1 text-text-secondary hover:bg-bg-hover">×</Popover.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {isLoading || activityLoading ? <p className="p-3 text-sm text-text-secondary">{t('loadingActivity')}</p> : <>
                {entries.map((entry) => entry.kind === 'notification'
                  ? <NotificationItem key={`notification-${entry.value.id}`} notification={entry.value} onClose={() => setNotificationsOpen(false)} />
                  : <div key={`activity-${entry.value.id}`} className="rounded-lg px-3 py-2.5 text-sm text-text-primary"><p>{t(entry.value.action)}{entry.value.asset_name ? `: ${entry.value.asset_name}` : ''}</p><p className="mt-1 text-xs text-text-tertiary">{formatRelativeTime(entry.value.created_at)}</p></div>)}
                {activityError && <p role="alert" className="p-3 text-sm text-status-error">{t(activityError)}</p>}
                {!activityError && !notifications.length && !activity.length && <p className="p-3 text-sm text-text-secondary">{t('noActivity')}</p>}
              </>}
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
  )
}
