import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { screen, fireEvent } from '@testing-library/react'
import { render } from '@/test/render-with-locale'
import { AssetGrid } from '../asset-grid'
import type { Asset, User } from '@/types'

// AssetGrid reads layout (and several cosmetic settings) from useViewStore,
// which persists to localStorage — this test environment doesn't provide a
// working one (a known, pre-existing gap; see the ~30 unrelated failures
// elsewhere in this suite for the same root cause), and the persist
// middleware resolves its storage engine at module-import time, before any
// per-test stubbing could take effect anyway. Mocking the store module
// entirely sidesteps both problems and keeps this test about the actual
// regression (click routing), not view-store's persistence.
const mockViewState = vi.hoisted(() => ({ layout: 'grid' as 'grid' | 'list', aspectRatio: 'landscape' as 'landscape' | 'square' | 'portrait' }))
const setLayout = vi.hoisted(() => vi.fn())
vi.mock('@/stores/view-store', () => ({
  useViewStore: () => ({
    layout: mockViewState.layout,
    setLayout,
    cardSize: 'M',
    aspectRatio: mockViewState.aspectRatio,
    thumbnailScale: 'fill',
    showCardInfo: true,
    titleLines: '2',
    flattenFolders: false,
    showFileSize: true,
    showUploader: true,
    sortKey: 'custom',
    sortDirection: 'asc',
  }),
}))

const asset: Asset = {
  id: 'a1',
  project_id: 'p1',
  name: 'Test asset',
  description: null,
  asset_type: 'video',
  status: 'in_review',
  rating: null,
  assignee_id: null,
  folder_id: null,
  due_date: null,
  keywords: [],
  created_by: 'u1',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  deleted_at: null,
}

function setCoarsePointer(isCoarse: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)' ? isCoarse : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
}

describe('AssetGrid single-tap-to-open on touch', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('grid view', () => {
    beforeEach(() => {
      mockViewState.layout = 'grid'
      mockViewState.aspectRatio = 'landscape'
    })

    it.each([['landscape', 'aspect-video'], ['square', 'aspect-square'], ['portrait', 'aspect-[3/4]']] as const)(
      'applies %s to both video and folder previews', (ratio, expected) => {
        mockViewState.aspectRatio = ratio
        const folder = { id: 'f1', name: 'Folder', project_id: 'p1', item_count: 0 } as import('@/types').Folder
        render(<AssetGrid assets={[asset]} projectId="p1" folders={[folder]} thumbnails={{ a1: '/cover.jpg' }} />)
        expect(screen.getByAltText('Test asset').parentElement).toHaveClass(expected)
        expect(screen.getByText('Folder').parentElement?.parentElement?.previousElementSibling).toHaveClass(expected)
        expect(screen.getByAltText('Test asset')).toHaveClass('absolute', 'object-cover')
      },
    )

    it('a single click opens the asset directly on a coarse (touch) pointer', () => {
      setCoarsePointer(true)
      const onAssetSelect = vi.fn()
      const onAssetOpen = vi.fn()
      render(
        <AssetGrid assets={[asset]} projectId="p1" onAssetSelect={onAssetSelect} onAssetOpen={onAssetOpen} />,
      )
      fireEvent.click(screen.getByText('Test asset'))
      expect(onAssetOpen).toHaveBeenCalledWith(asset)
      expect(onAssetSelect).not.toHaveBeenCalled()
    })

    it('a single click opens on a fine (mouse) pointer', () => {
      setCoarsePointer(false)
      const onAssetSelect = vi.fn()
      const onAssetOpen = vi.fn()
      render(
        <AssetGrid assets={[asset]} projectId="p1" onAssetSelect={onAssetSelect} onAssetOpen={onAssetOpen} />,
      )
      fireEvent.click(screen.getByText('Test asset'))
      expect(onAssetSelect).not.toHaveBeenCalled()
      expect(onAssetOpen).toHaveBeenCalledWith(asset)
    })

    it('Enter opens the focused card', () => {
      setCoarsePointer(false)
      const onAssetOpen = vi.fn()
      render(<AssetGrid assets={[asset]} projectId="p1" onAssetOpen={onAssetOpen} />)
      fireEvent.keyDown(screen.getByRole('link', { name: /Test asset/ }), { key: 'Enter' })
      expect(onAssetOpen).toHaveBeenCalledWith(asset)
    })

    it('places actions in the same toolbar as selection', () => {
      render(<AssetGrid assets={[asset]} projectId="p1" heading="Tratamiento de aguas" actions={<button>Compartir carpeta</button>} />)
      expect(screen.getAllByRole('button', { name: 'Compartir carpeta' })).toHaveLength(1)
      expect(screen.getByRole('button', { name: 'Compartir carpeta' }).parentElement?.parentElement).toContainElement(screen.getByRole('checkbox', { name: 'Select all' }))
    })

    it('shows the uploader avatar using the author data', () => {
      const author = { id: 'u1', name: 'Ana Pérez', avatar_url: null, avatar_color: '#123456' } as User
      render(<AssetGrid assets={[asset]} projectId="p1" authors={{ u1: author }} />)
      expect(screen.getByText('AP')).toBeInTheDocument()
      expect(screen.getByText(/Ana Pérez/)).toBeInTheDocument()
    })

    it('groups video cards separately from the toolbar', () => {
      render(<AssetGrid assets={[asset]} projectId="p1" />)
      const contents = screen.getByRole('region', { name: 'Library contents' })
      expect(contents).toContainElement(screen.getByText('Test asset'))
      expect(contents).not.toContainElement(screen.getByRole('checkbox', { name: 'Select all' }))
      expect(contents).toHaveClass('grid-cols-2', 'xl:grid-cols-5')
    })

    it('offers direct list and grid controls', () => {
      render(<AssetGrid assets={[asset]} projectId="p1" />)
      expect(screen.getByRole('button', { name: 'Grid' })).toHaveAttribute('aria-pressed', 'true')
      fireEvent.click(screen.getByRole('button', { name: 'List' }))
      expect(setLayout).toHaveBeenCalledWith('list')
    })

    it('selects and clears the visible items using the toolbar', () => {
      render(<AssetGrid assets={[asset]} projectId="p1" />)
      const selectAll = screen.getByRole('checkbox', { name: 'Select all' })
      fireEvent.click(selectAll)
      expect(selectAll).toBeChecked()
      expect(screen.getByRole('button', { name: 'Deselect Test asset' })).toHaveAttribute('aria-pressed', 'true')
      fireEvent.click(selectAll)
      expect(selectAll).not.toBeChecked()
    })
  })

  describe('list view', () => {
    beforeEach(() => {
      mockViewState.layout = 'list'
    })

    it('a single click opens the asset directly on a coarse (touch) pointer', () => {
      setCoarsePointer(true)
      const onAssetSelect = vi.fn()
      const onAssetOpen = vi.fn()
      render(
        <AssetGrid assets={[asset]} projectId="p1" onAssetSelect={onAssetSelect} onAssetOpen={onAssetOpen} />,
      )
      fireEvent.click(screen.getByText('Test asset'))
      expect(onAssetOpen).toHaveBeenCalledWith(asset)
      expect(onAssetSelect).not.toHaveBeenCalled()
    })

    it('a single click opens on a fine (mouse) pointer', () => {
      setCoarsePointer(false)
      const onAssetSelect = vi.fn()
      const onAssetOpen = vi.fn()
      render(
        <AssetGrid assets={[asset]} projectId="p1" onAssetSelect={onAssetSelect} onAssetOpen={onAssetOpen} />,
      )
      fireEvent.click(screen.getByText('Test asset'))
      expect(onAssetSelect).not.toHaveBeenCalled()
      expect(onAssetOpen).toHaveBeenCalledWith(asset)
    })
  })
})
