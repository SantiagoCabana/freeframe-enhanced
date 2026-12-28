import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/render-with-locale'

const { state, mutate } = vi.hoisted(() => ({
  state: { foldersLoading: false, foldersError: undefined as Error | undefined },
  mutate: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'p1' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('swr', () => ({
  default: (key: string | null) => {
    const folders = typeof key === 'string' && key.startsWith('/projects/p1/folders')
    return {
      data: typeof key !== 'string' ? undefined
        : key === '/projects/p1' ? { id: 'p1', name: 'Clases', is_public: false }
        : key === '/projects/p1/members' ? [{ user_id: 'u1', role: 'owner' }]
        : key.startsWith('/projects/p1/assets') ? []
        : folders && !state.foldersLoading && !state.foldersError ? []
        : undefined,
      error: folders ? state.foldersError : undefined,
      isLoading: folders && state.foldersLoading,
      mutate,
    }
  },
  mutate: vi.fn(),
}))
const { storeHook } = vi.hoisted(() => ({
  storeHook: (s: Record<string, unknown>) =>
    (selector?: (x: Record<string, unknown>) => unknown) =>
      (typeof selector === 'function' ? selector(s) : s),
}))
vi.mock('@/stores/auth-store', () => ({ useAuthStore: storeHook({ user: { id: 'u1', name: 'Owner' } }) }))
vi.mock('@/stores/view-store', () => ({ useViewStore: storeHook({ rightPanelOpen: false, sortKey: 'custom', sortDirection: 'asc', viewMode: 'grid' }) }))
vi.mock('@/stores/breadcrumb-store', () => ({ useBreadcrumbStore: storeHook({ setExtraCrumbs: vi.fn(), setLabel: vi.fn() }) }))
vi.mock('@/hooks/use-comments', () => ({
  useComments: () => ({ comments: [], resolveComment: vi.fn(), deleteComment: vi.fn(), addReaction: vi.fn(), removeReaction: vi.fn(), createComment: vi.fn() }),
}))
vi.mock('@/hooks/use-folders', () => ({
  useFolders: () => ({ tree: [], mutateTree: vi.fn(), createFolder: vi.fn(), renameFolder: vi.fn(), moveFolder: vi.fn(), deleteFolder: vi.fn(), moveAsset: vi.fn(), bulkMove: vi.fn(), restoreAsset: vi.fn(), restoreFolder: vi.fn() }),
  useTrash: () => ({ trash: undefined, mutateTrash: vi.fn() }),
}))
vi.mock('@/hooks/use-share-links', () => ({
  useShareLinks: () => ({ shareLinks: [], toggleEnabled: vi.fn(), deleteShareLink: vi.fn(), createFolderShare: vi.fn(), mutateShareLinks: vi.fn() }),
}))
vi.mock('@/hooks/use-page-title', () => ({ usePageTitle: () => undefined }))
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  api: { get: vi.fn().mockResolvedValue([]), post: vi.fn(), patch: vi.fn() },
}))
vi.mock('@/components/projects/asset-grid', () => ({
  AssetGrid: ({ isLoading }: { isLoading?: boolean }) => <div>{isLoading ? 'grid loading' : 'grid ready'}</div>,
}))
vi.mock('@/components/review/comment-panel', () => ({ CommentPanel: () => null }))
vi.mock('@/components/projects/share-links-table', () => ({ ShareLinksTable: () => null }))
vi.mock('@/components/projects/share-link-detail', () => ({ ShareLinkContent: () => null, ShareLinkSettingsPanel: () => null }))
vi.mock('@/components/projects/share-create-dialog', () => ({ ShareCreateDialog: () => null }))

import ProjectDetailPage from '../page'
import { ToastProvider } from '@/components/shared/toast'

const renderPage = () => render(<ToastProvider><ProjectDetailPage /></ToastProvider>)

beforeEach(() => {
  state.foldersLoading = false
  state.foldersError = undefined
  mutate.mockClear()
})

describe('project library loading', () => {
  it('keeps the skeleton until folders arrive, even when the asset list is already empty', () => {
    state.foldersLoading = true
    renderPage()
    expect(screen.getByText('grid loading')).toBeInTheDocument()
  })

  it('shows a retryable error instead of an empty folder when the listing fails', async () => {
    state.foldersError = new Error('offline')
    renderPage()
    expect(screen.getByText('Could not load this folder')).toBeInTheDocument()
    expect(screen.queryByText('grid ready')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(mutate).toHaveBeenCalledTimes(2)
  })
})
