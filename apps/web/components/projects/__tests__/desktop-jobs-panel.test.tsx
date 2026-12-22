import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from '@/test/render-with-locale'
import { DesktopJobsPanel } from '../desktop-jobs-panel'
import type { DesktopJob } from '@/types'

// Convertir y subir desde la app de escritorio ocurre en el equipo de quien
// sube y puede durar horas. Sin este panel, un vídeo en camino se veía igual
// que uno que nadie había empezado, y una subida cortada por un reinicio
// parecía seguir en marcha para siempre.

const state = vi.hoisted(() => ({ jobs: [] as DesktopJob[] }))
vi.mock('@/hooks/use-desktop-jobs', () => ({
  useDesktopJobs: () => ({ jobs: state.jobs, isLoading: false, error: undefined, mutateDesktopJobs: vi.fn() }),
}))

function makeJob(overrides: Partial<DesktopJob> = {}): DesktopJob {
  return {
    id: 'j1',
    client_job_id: 'c1',
    project_id: 'p1',
    user_id: 'u1',
    user_name: 'Ana',
    label: 'Clase 1.mp4',
    phase: 'converting',
    percent: 40,
    eta_sec: 300,
    asset_id: null,
    version_id: null,
    error: null,
    is_stalled: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

describe('DesktopJobsPanel', () => {
  beforeEach(() => { state.jobs = [] })

  it('stays out of the way when nothing is being published', () => {
    const { container } = render(<DesktopJobsPanel projectId="p1" />)
    // Un proyecto en calma no gana nada con una sección vacía ocupando el
    // sitio de los vídeos.
    expect(container).toBeEmptyDOMElement()
  })

  it('names the file, who is publishing it and what is happening to it', () => {
    state.jobs = [makeJob()]
    render(<DesktopJobsPanel projectId="p1" />)

    expect(screen.getByText('Clase 1.mp4')).toBeInTheDocument()
    expect(screen.getByText(/by Ana/)).toBeInTheDocument()
    expect(screen.getByText('Converting')).toBeInTheDocument()
    // La espera es el dato que decide si conviene quedarse o volver luego.
    expect(screen.getByText(/5 min left/)).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Clase 1.mp4' })).toHaveAttribute('aria-valuenow', '40')
  })

  it('tells converting from uploading: only one of them moves bytes', () => {
    state.jobs = [makeJob({ phase: 'uploading', label: 'Clase 2.mp4' })]
    render(<DesktopJobsPanel projectId="p1" />)
    expect(screen.getByText('Uploading')).toBeInTheDocument()
    expect(screen.queryByText('Converting')).not.toBeInTheDocument()
  })

  it('reads a queued file as waiting, not as work in progress', () => {
    state.jobs = [makeJob({ phase: 'waiting', percent: null, eta_sec: null })]
    render(<DesktopJobsPanel projectId="p1" />)
    expect(screen.getByText('Waiting')).toBeInTheDocument()
    // Una barra a cero diría "no avanza", que no es lo mismo que "aún no
    // empezó": sin dato de avance, no se dibuja.
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('says a computer went quiet instead of pretending it is still uploading', () => {
    state.jobs = [makeJob({ phase: 'uploading', is_stalled: true, eta_sec: 300 })]
    render(<DesktopJobsPanel projectId="p1" />)

    expect(screen.getByText('Interrupted')).toBeInTheDocument()
    expect(screen.queryByText('Uploading')).not.toBeInTheDocument()
    // La estimación que dejó el último informe ya no significa nada.
    expect(screen.queryByText(/left/)).not.toBeInTheDocument()
    expect(screen.getByTitle(/stopped reporting/)).toBeInTheDocument()
  })

  it('shows every computer publishing into the project, not just one', () => {
    state.jobs = [
      makeJob({ id: 'j1', label: 'Clase 1.mp4', user_name: 'Ana' }),
      makeJob({ id: 'j2', label: 'Clase 2.mp4', user_name: 'Luis', phase: 'uploading' }),
    ]
    render(<DesktopJobsPanel projectId="p1" />)
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByText(/by Luis/)).toBeInTheDocument()
  })

  it('rounds a long wait into hours so it reads at a glance', () => {
    state.jobs = [makeJob({ eta_sec: 8100 })]
    render(<DesktopJobsPanel projectId="p1" />)
    expect(screen.getByText(/2 h 15 min left/)).toBeInTheDocument()
  })

  it('keeps an impossible percent inside the bar', () => {
    state.jobs = [makeJob({ percent: 140 })]
    render(<DesktopJobsPanel projectId="p1" />)
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')
  })
})
