import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { render } from '@/test/render-with-locale'
import { getGradientForProject } from '@/lib/gradient-utils'
import type { Project } from '@/types'
import { NextIntlClientProvider } from 'next-intl'
import spanish from '@/messages/es.json'

// The list view drew one purple gradient for every project, where the grid
// shows each project's poster or its own gradient. Both now show the same.

const { viewState, projects, videos, swrState } = vi.hoisted(() => ({
  swrState: { projectsError: null as Error | null, mutate: (() => undefined) as () => void },
  viewState: { layout: 'list' as 'grid' | 'list' },
  projects: [] as Project[],
  videos: [] as { id: string; project_id: string; name: string; asset_type: 'video'; created_by: string; created_at: string; thumbnail_url: string | null; latest_version?: { files: { duration_seconds: number }[] } }[],
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('swr', () => ({ default: (key: string | null) => key === '/projects' && swrState.projectsError
  ? { data: undefined, error: swrState.projectsError, isLoading: false, mutate: swrState.mutate }
  : { data: key === '/projects' ? projects : key?.startsWith('/me/assets?') ? videos : [], isLoading: false, mutate: vi.fn() } }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }))
vi.mock('@/hooks/use-page-title', () => ({ usePageTitle: () => undefined }))
vi.mock('@/hooks/use-projects-view-ready', () => ({ useProjectsViewReady: () => true }))
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector?: (s: unknown) => unknown) => {
    const state = { user: { id: 'u1' } }
    return typeof selector === 'function' ? selector(state) : state
  },
}))
vi.mock('@/stores/projects-view-store', () => ({
  useProjectsViewStore: () => ({
    layout: viewState.layout,
    cardSize: 'M',
    showCardInfo: true,
    sortKey: 'name',
    sortDirection: 'asc',
  }),
}))
vi.mock('@/components/projects/projects-appearance-popover', () => ({ ProjectsAppearancePopover: () => null }))
vi.mock('@/components/projects/projects-sort-popover', () => ({ ProjectsSortPopover: () => null }))

import ProjectsPage from '../page'

function project(id: string, name: string, poster_url: string | null = null): Project {
  return {
    id, name, poster_url,
    description: null,
    created_by: 'u1',
    project_type: 'personal',
    created_at: '2026-01-01T00:00:00Z',
    deleted_at: null,
  }
}

/** Each project's picture in the current view, by name. */
function pictures() {
  return Object.fromEntries(
    projects.map((p) => {
      const img = screen.queryByRole('img', { name: p.name })
      const gradient = document.querySelector(`[data-project-poster="${p.id}"]`)
      return [p.name, img ? img.getAttribute('src') : gradient?.className ?? null]
    }),
  )
}

beforeEach(() => {
  videos.length = 0
  projects.length = 0
  projects.push(
    project('11111111-aaaa', 'Alpha', 'https://cdn/alpha.jpg'),
    project('22222222-bbbb', 'Bravo'),
    project('33333333-cccc', 'Charlie'),
  )
})

describe('project pictures in the list view', () => {
  it('shows the library and project controls in Spanish', () => {
    render(<NextIntlClientProvider locale="es" messages={spanish}><ProjectsPage /></NextIntlClientProvider>)
    expect(screen.getByRole('heading', { name: 'Mi biblioteca' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Mis proyectos' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Nuevo proyecto' }).length).toBeGreaterThan(0)
  })
  it('shows a retryable error instead of "no projects" when the list fails to load', () => {
    const mutate = vi.fn()
    swrState.projectsError = new Error('offline')
    swrState.mutate = mutate
    try {
      render(<ProjectsPage />)
      expect(screen.queryByText('No projects yet')).not.toBeInTheDocument()
      expect(screen.getByText('Could not load projects')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(mutate).toHaveBeenCalledTimes(1)
    } finally {
      swrState.projectsError = null
    }
  })
  it('shows recent videos before projects with links to their detail pages', () => {
    videos.push({ id: 'v1', project_id: 'p1', name: 'Recent lesson', asset_type: 'video', created_by: 'other', created_at: '2026-01-01', thumbnail_url: null })
    render(<ProjectsPage />)
    expect(screen.getByRole('link', { name: 'Recent lesson' })).toBeInTheDocument()
    expect(screen.getByText('Recent videos').compareDocumentPosition(screen.getByText('My Projects')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps recent videos in a compact strip and moves it with the arrows', () => {
    for (let i = 1; i <= 5; i++) videos.push({ id: `v${i}`, project_id: 'p1', name: `Lesson ${i}`, asset_type: 'video', created_by: 'other', created_at: '2026-01-01', thumbnail_url: null })
    render(<ProjectsPage />)
    expect(screen.getByRole('button', { name: 'Previous videos' })).toBeDisabled()
    expect(screen.getByText('Lesson 5')).toBeInTheDocument()
    const strip = screen.getByRole('link', { name: 'Lesson 1' }).parentElement!
    const scrollBy = vi.fn()
    Object.defineProperties(strip, { clientWidth: { value: 400 }, scrollWidth: { value: 1000 }, scrollBy: { value: scrollBy } })
    fireEvent.scroll(strip)
    fireEvent.click(screen.getByRole('button', { name: 'Next videos' }))
    expect(scrollBy).toHaveBeenCalledWith({ left: 400, behavior: 'smooth' })
  })
  it('uses the library video card with duration and menu', () => {
    videos.push({ id: 'v1', project_id: 'p1', name: 'Lesson', asset_type: 'video', created_by: 'other', created_at: '2026-12-16T12:00:00Z', thumbnail_url: null, latest_version: { files: [{ duration_seconds: 208 }] } })
    render(<ProjectsPage />)
    expect(screen.getByText('December 16, 2026')).toBeInTheDocument()
    expect(screen.getByText('03:28')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Lesson menu' })).toBeInTheDocument()
  })
  it('show the poster where there is one', () => {
    viewState.layout = 'list'
    render(<ProjectsPage />)
    expect(screen.getByRole('img', { name: 'Alpha' }).getAttribute('src')).toBe('https://cdn/alpha.jpg')
  })

  it('show each project its own gradient, not one for all', () => {
    viewState.layout = 'list'
    render(<ProjectsPage />)
    for (const p of projects.slice(1)) {
      const el = document.querySelector(`[data-project-poster="${p.id}"]`)!
      expect(el.className).toContain(getGradientForProject(p.id))
    }
  })

  it('match the grid view exactly', () => {
    viewState.layout = 'grid'
    const grid = render(<ProjectsPage />)
    const inGrid = pictures()
    grid.unmount()

    viewState.layout = 'list'
    render(<ProjectsPage />)
    expect(pictures()).toEqual(inGrid)
  })
})
