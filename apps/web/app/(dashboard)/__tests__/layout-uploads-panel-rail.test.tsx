/**
 * The uploads panel opens against the sidebar's right edge, wherever that is.
 *
 * It was pinned at 52px, the collapsed rail's width. With the sidebar expanded
 * to 220px the panel opened on top of it and cut every label back to its first
 * letter, which undoes the one thing expanding the sidebar is for.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent } from '@testing-library/react'
import { render } from '@/test/render-with-locale'

vi.mock('next/navigation', () => ({ usePathname: () => '/projects/p1' }))
vi.mock('@/stores/auth-store', () => ({ useAuthStore: () => ({ fetchUser: vi.fn() }) }))
vi.mock('@/components/layout/sidebar', () => ({
  Sidebar: ({ onToggle }: { onToggle: () => void }) => <button onClick={onToggle}>toggle</button>,
}))
vi.mock('@/components/layout/header', () => ({ Header: () => null }))
vi.mock('@/components/layout/command-palette', () => ({ CommandPalette: () => null }))
vi.mock('@/hooks/use-desktop-jobs', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-desktop-jobs')>()),
  useDesktopJobs: () => ({ jobs: [], isLoading: false, error: undefined, mutateDesktopJobs: vi.fn() }),
}))
vi.mock('@/components/shared/powered-by-badge', () => ({ PoweredByBadge: () => null }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn().mockResolvedValue([]), post: vi.fn() } }))

import DashboardLayout from '../layout'
import { useUploadsPanel } from '@/stores/uploads-panel-store'
import { setViewportWidth } from '@/test/setup'

/** The panel's own box: the element that carries its left offset. */
function panelBox(): HTMLElement {
  return screen.getByText('Uploads', { selector: 'h2, h3, span, p' }).closest('.left-safe') as HTMLElement
}

describe('the uploads panel beside the sidebar', () => {
  beforeEach(() => { useUploadsPanel.setState({ open: true }) })

  it('sits beside the rail while the sidebar is collapsed', () => {
    render(<DashboardLayout><div>page</div></DashboardLayout>)

    fireEvent.click(screen.getByText('toggle'))

    expect(panelBox().className).toContain('[--ff-left:52px]')
    expect(panelBox().className).not.toContain('md:[--ff-left:220px]')
  })

  it('opens beside the expanded sidebar, which is the default, instead of covering it', () => {
    render(<DashboardLayout><div>page</div></DashboardLayout>)

    expect(panelBox().className).toContain('md:[--ff-left:220px]')
  })

  it('starts collapsed on a phone-width screen', () => {
    setViewportWidth(390)
    try {
      render(<DashboardLayout><div>page</div></DashboardLayout>)

      expect(panelBox().className).not.toContain('md:[--ff-left:220px]')
    } finally {
      setViewportWidth(1024)
    }
  })

  it('keeps the collapsed offset as the base, so a phone never loses the panel', () => {
    // The panel is a hard 380px. 220 + 380 is wider than a phone, the page
    // root does not scroll sideways, and there is no gesture that reaches what
    // falls off -- so with the offset ungated the close button and the whole
    // tab bar sit outside the screen with only a backdrop tap to escape.
    render(<DashboardLayout><div>page</div></DashboardLayout>)

    expect(panelBox().className).toContain('[--ff-left:52px]')
  })
})
