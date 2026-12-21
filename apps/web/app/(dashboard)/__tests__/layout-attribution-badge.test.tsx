import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

let pathname = '/projects/p1'

vi.mock('next/navigation', () => ({ usePathname: () => pathname }))
vi.mock('@/stores/auth-store', () => ({ useAuthStore: () => ({ fetchUser: vi.fn() }) }))
vi.mock('@/stores/upload-store', () => ({
  // `files` and the two helpers are what the leave guard the shell mounts
  // reads; with no uploads it stays disarmed.
  useUploadStore: (select?: (s: object) => unknown) => {
    const state = { fetchHistory: vi.fn(), files: [] }
    return select ? select(state) : state
  },
  visibleFiles: (s: { files: unknown[] }) => s.files,
  wouldStopOnLeave: () => false,
}))
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => <div>rail</div> }))
vi.mock('@/components/layout/header', () => ({
  Header: () => <div data-testid="header">header</div>,
}))
vi.mock('@/components/layout/command-palette', () => ({ CommandPalette: () => null }))
vi.mock('@/components/layout/uploads-panel', () => ({ UploadsPanel: () => null }))
vi.mock('@/components/layout/upload-sse-bridge', () => ({ UploadSSEBridge: () => null }))
vi.mock('@/components/shared/powered-by-badge', () => ({
  PoweredByBadge: () => <a data-testid="floating-badge" href="/">Powered by FreeFrame</a>,
}))

import DashboardLayout from '../layout'

function renderAt(path: string) {
  pathname = path
  return render(
    <DashboardLayout>
      <div>page</div>
    </DashboardLayout>,
  )
}

beforeEach(() => { pathname = '/projects/p1' })

describe('the floating attribution badge', () => {
  it('is not rendered on an asset viewer route, where it covered the send button', () => {
    renderAt('/projects/6f1e/assets/a42')

    expect(screen.queryByTestId('floating-badge')).toBeNull()
  })

  it('is not rendered on an ordinary dashboard route', () => {
    renderAt('/projects/p1')

    expect(screen.queryByTestId('floating-badge')).toBeNull()
  })

  it('still hides the ordinary header on the asset viewer', () => {
    renderAt('/projects/6f1e/assets/a42')
    expect(screen.queryByTestId('header')).toBeNull()
    expect(screen.queryByTestId('floating-badge')).toBeNull()
  })

  it('is not fooled by a project route that merely mentions assets', () => {
    // The regex needs a real `/assets/<id>` segment pair, not the word.
    renderAt('/projects/my-assets-archive')

    expect(screen.queryByTestId('floating-badge')).toBeNull()
  })
})
