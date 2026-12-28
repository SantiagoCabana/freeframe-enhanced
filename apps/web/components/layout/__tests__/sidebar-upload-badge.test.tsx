/**
 * The count on the sidebar's Uploads button is the desktop app work on its
 * way: waiting, converting or uploading. The web itself does not upload video.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from '@/test/render-with-locale'

vi.mock('next/navigation', () => ({ usePathname: () => '/projects' }))
const { stable } = vi.hoisted(() => ({
  stable: {
    auth: { user: { name: 'Ada', email: 'ada@example.com' }, logout: () => {}, isSuperAdmin: false },
    notifications: { unreadCount: 0, fetchNotifications: () => {} },
    branding: { orgName: '', orgLogoDark: null, orgLogoLight: null },
  },
}))
vi.mock('@/stores/auth-store', () => ({ useAuthStore: () => stable.auth }))
vi.mock('@/stores/notification-store', () => ({ useNotificationStore: () => stable.notifications }))
vi.mock('@/components/shared/branding-provider', () => ({ useBranding: () => stable.branding }))
vi.mock('@/hooks/use-resolved-theme', () => ({ useResolvedTheme: () => 'dark' }))
vi.mock('@/components/shared/avatar', () => ({ Avatar: () => null }))
vi.mock('@/components/shared/themed-default-logo', () => ({ ThemedDefaultLogo: () => null }))
vi.mock('@/components/shared/storage-usage', () => ({ StorageUsage: () => null, StorageRing: () => null }))
vi.mock('@/components/layout/notification-drawer', () => ({ NotificationDrawer: () => null }))
vi.mock('swr', () => ({ default: () => ({ data: undefined }), mutate: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn().mockResolvedValue([]), post: vi.fn() } }))
const desktop = vi.hoisted(() => ({ jobs: [] as Array<Record<string, unknown>> }))
vi.mock('@/hooks/use-desktop-jobs', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-desktop-jobs')>()),
  useDesktopJobs: () => ({ jobs: desktop.jobs, isLoading: false, error: undefined, mutateDesktopJobs: vi.fn() }),
}))

import { Sidebar } from '../sidebar'

const badge = () => screen.getByTitle('Uploads').textContent

describe('the Uploads badge in the sidebar', () => {
  beforeEach(() => {
    desktop.jobs = []
  })

  it('counts the desktop app work on its way, not what failed', () => {
    desktop.jobs = [
      { id: 'a', phase: 'converting', is_stalled: false },
      { id: 'b', phase: 'waiting', is_stalled: false },
      { id: 'c', phase: 'uploading', is_stalled: false },
      { id: 'd', phase: 'failed', is_stalled: false },
      { id: 'e', phase: 'cancelled', is_stalled: false },
    ]
    render(<Sidebar collapsed onToggle={() => {}} />)
    expect(badge()).toBe('3')
  })

  it('shows nothing with nothing on its way', () => {
    render(<Sidebar collapsed onToggle={() => {}} />)
    expect(badge()).toBe('')
  })
})

describe('the Uploads icon in the sidebar', () => {
  const button = () => screen.getByTitle('Uploads').closest('button')!
  const icon = () => screen.getByTestId('uploads-icon')

  beforeEach(() => {
    desktop.jobs = []
  })

  it('stays still with nothing on its way', () => {
    render(<Sidebar collapsed onToggle={() => {}} />)
    expect(button()).not.toHaveAttribute('data-uploading')
    expect(icon().getAttribute('class')).not.toContain('animate-upload-rise')
  })

  it('moves while the desktop app converts or uploads, collapsed or not, not for an interrupted job', () => {
    desktop.jobs = [{ id: 'a', phase: 'uploading', is_stalled: true }]
    const { unmount } = render(<Sidebar collapsed onToggle={() => {}} />)
    expect(icon().getAttribute('class')).not.toContain('animate-upload-rise')
    unmount()

    desktop.jobs = [{ id: 'a', phase: 'uploading', is_stalled: false }]
    const second = render(<Sidebar collapsed onToggle={() => {}} />)
    expect(button()).toHaveAttribute('data-uploading', 'true')
    expect(icon().getAttribute('class')).toContain('animate-upload-rise')
    second.unmount()

    render(<Sidebar collapsed={false} onToggle={() => {}} />)
    expect(screen.getByTestId('uploads-icon').getAttribute('class')).toContain('animate-upload-rise')
  })
})
