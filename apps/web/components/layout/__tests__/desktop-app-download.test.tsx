/**
 * "Download the App" sits in the sidebar right above the storage indicator and
 * downloads the latest desktop release for the visitor's system straight from
 * the project's GitHub releases.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from '@/test/render-with-locale'

vi.mock('next/navigation', () => ({ usePathname: () => '/projects' }))
const { stable } = vi.hoisted(() => ({
  stable: {
    auth: { user: { name: 'Ada', email: 'ada@example.com' }, logout: () => {}, isSuperAdmin: false },
    notifications: { unreadCount: 0, fetchNotifications: () => {} },
    branding: { orgName: '', orgLogoDark: null, orgLogoLight: null },
    instance: { storage_used_bytes: 10, storage_limit_bytes: null },
  },
}))
vi.mock('@/stores/auth-store', () => ({ useAuthStore: () => stable.auth }))
vi.mock('@/stores/notification-store', () => ({ useNotificationStore: () => stable.notifications }))
vi.mock('@/components/shared/branding-provider', () => ({ useBranding: () => stable.branding }))
vi.mock('@/hooks/use-resolved-theme', () => ({ useResolvedTheme: () => 'dark' }))
vi.mock('@/components/shared/avatar', () => ({ Avatar: () => null }))
vi.mock('@/components/shared/themed-default-logo', () => ({ ThemedDefaultLogo: () => null }))
vi.mock('@/components/shared/storage-usage', () => ({
  StorageUsage: () => <div data-testid="storage">Storage used</div>,
  StorageRing: () => <div data-testid="storage">ring</div>,
}))
vi.mock('swr', () => ({ default: () => ({ data: stable.instance }), mutate: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn().mockResolvedValue([]), post: vi.fn() } }))

import { Sidebar } from '../sidebar'
import { DESKTOP_DOWNLOADS, detectDesktopPlatform } from '../desktop-app-download'

function setNavigator(userAgent: string, platform: string) {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform)
}

afterEach(() => vi.restoreAllMocks())

describe('Download the App in the sidebar', () => {
  it('sits right above the storage indicator', () => {
    render(<Sidebar collapsed={false} onToggle={() => {}} />)
    const link = screen.getByRole('link', { name: /Download the App/ })
    const storage = screen.getByTestId('storage')
    expect(link.compareDocumentPosition(storage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(link.nextElementSibling).toBe(storage.parentElement)
    expect(link).toHaveTextContent('Download the App')
  })

  it('downloads the Windows build on Windows', () => {
    setNavigator('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    render(<Sidebar collapsed={false} onToggle={() => {}} />)
    expect(screen.getByRole('link', { name: /Download the App/ })).toHaveAttribute('href', DESKTOP_DOWNLOADS.windows)
  })

  it('downloads the AppImage on Linux, and keeps the button when the sidebar is collapsed', () => {
    setNavigator('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64')
    render(<Sidebar collapsed onToggle={() => {}} />)
    const link = screen.getByRole('link', { name: /Download the App/ })
    expect(link).toHaveAttribute('href', DESKTOP_DOWNLOADS.linux)
    expect(link).not.toHaveTextContent('Download the App')
  })

  it('sends any other system to the releases page', () => {
    expect(detectDesktopPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', platform: 'MacIntel' })).toBe('other')
    expect(detectDesktopPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 14)', platform: 'Linux armv8l' })).toBe('other')
    expect(detectDesktopPlatform(undefined)).toBe('other')
  })

  it('only points at this project\'s GitHub releases', () => {
    for (const url of Object.values(DESKTOP_DOWNLOADS)) {
      expect(url.startsWith('https://github.com/SantiagoCabana/freeframe-enhanced/releases/')).toBe(true)
    }
  })
})
