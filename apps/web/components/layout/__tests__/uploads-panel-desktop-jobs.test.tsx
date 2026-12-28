/**
 * The Uploads panel shows what the desktop app is converting and uploading:
 * on Active while it is on its way, on Failed for a day when it went wrong.
 * Complete lists the videos you uploaded recently. The web itself does not
 * upload video, so the job rows offer no actions.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, within, fireEvent } from '@testing-library/react'
import { render } from '@/test/render-with-locale'
import { render as renderBase } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import es from '@/messages/es.json'
import type { AssetResponse, DesktopJob } from '@/types'

const desktop = vi.hoisted(() => ({ jobs: [] as DesktopJob[], enabled: [] as boolean[] }))
const owned = vi.hoisted(() => ({ assets: [] as unknown[], keys: [] as (string | null)[] }))

vi.mock('swr', () => ({
  default: (key: string | null) => {
    owned.keys.push(key)
    return { data: key ? owned.assets : undefined, isLoading: false }
  },
}))
vi.mock('@/hooks/use-desktop-jobs', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-desktop-jobs')>()),
  useDesktopJobs: (enabled = true) => {
    desktop.enabled.push(enabled)
    return { jobs: enabled ? desktop.jobs : [], isLoading: false, error: undefined, mutateDesktopJobs: vi.fn() }
  },
}))

import { UploadsPanel } from '../uploads-panel'
import { useUploadsPanel } from '@/stores/uploads-panel-store'

function job(overrides: Partial<DesktopJob> = {}): DesktopJob {
  return {
    id: 'job-1',
    project_id: 'p1',
    project_name: 'Clases',
    folder_id: 'f1',
    folder_name: 'Módulo 1',
    user_id: 'u2',
    user_name: 'Grace',
    label: 'Clase 01.mp4',
    phase: 'uploading',
    percent: 42,
    eta_sec: 120,
    asset_id: null,
    version_id: null,
    error: null,
    is_stalled: false,
    created_at: '2026-12-23T10:00:00Z',
    updated_at: '2026-12-23T10:00:00Z',
    ...overrides,
  }
}

function asset(id: string, status: string): AssetResponse {
  return {
    id,
    project_id: 'p1',
    name: `${id}.mp4`,
    latest_version: { id: `v-${id}`, processing_status: status, created_at: new Date().toISOString() },
  } as unknown as AssetResponse
}

const appRows = () => screen.queryAllByTestId('desktop-job-row')
const tab = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })
const header = () => screen.getByRole('heading', { name: /^Uploads/ })

function openPanel() {
  useUploadsPanel.setState({ open: true })
  return render(<UploadsPanel />)
}

beforeEach(() => {
  desktop.jobs = []
  desktop.enabled = []
  owned.assets = []
  owned.keys = []
  useUploadsPanel.setState({ open: false })
})

describe('desktop app work in the Uploads panel', () => {
  it('has Active, Complete and Failed, opening on Active', () => {
    openPanel()
    expect(screen.queryByRole('button', { name: /^All/ })).toBeNull()
    expect(tab('Active')).toHaveAttribute('aria-pressed', 'true')
    expect(tab('Complete')).toBeInTheDocument()
    expect(tab('Failed')).toBeInTheDocument()
  })

  it('shows the Spanish empty states without a history-clearing action', () => {
    useUploadsPanel.setState({ open: true })
    renderBase(<NextIntlClientProvider locale="es" messages={es}><UploadsPanel /></NextIntlClientProvider>)
    expect(screen.getByRole('heading', { name: 'Subidas' })).toBeInTheDocument()
    expect(screen.getByText('No hay subidas en curso')).toBeInTheDocument()
    fireEvent.click(tab('Completadas'))
    expect(screen.getByText('No hay subidas completadas')).toBeInTheDocument()
    fireEvent.click(tab('Fallidas'))
    expect(screen.getByText('No hay subidas fallidas')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /clear|borrar|limpiar/i })).toBeNull()
    expect(screen.getByRole('button', { name: 'Cerrar subidas' })).toBeInTheDocument()
  })

  it('lists recently uploaded videos on Complete, linking to each, and only ready ones', () => {
    owned.assets = [asset('done', 'ready'), asset('broken', 'failed')]
    openPanel()
    // Not asked for until the tab is opened.
    expect(owned.keys.every((key) => key === null)).toBe(true)

    fireEvent.click(tab('Complete'))
    const rows = screen.getAllByTestId('completed-upload')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('done.mp4')
    expect(rows[0]).toHaveAttribute('href', '/projects/p1/assets/done')
    expect(appRows()).toHaveLength(0)
  })

  it('opening a completed video closes the panel', () => {
    owned.assets = [asset('done', 'ready')]
    openPanel()
    fireEvent.click(tab('Complete'))
    fireEvent.click(screen.getByTestId('completed-upload'))
    expect(useUploadsPanel.getState().open).toBe(false)
  })

  it('lists a job on its way on Active, with where it goes and who sends it', () => {
    desktop.jobs = [job()]
    openPanel()

    const [r] = appRows()
    expect(within(r).getByText('Clase 01.mp4')).toBeInTheDocument()
    expect(within(r).getByText('Clases › Módulo 1')).toBeInTheDocument()
    expect(r).toHaveTextContent('by Grace')
    expect(within(r).getByText('Uploading')).toBeInTheDocument()
    expect(within(r).getByRole('progressbar', { name: 'Clase 01.mp4' })).toHaveAttribute('aria-valuenow', '42')
    // Nothing to click: the work is on someone else's machine.
    expect(within(r).queryByRole('button')).toBeNull()
    expect(tab('Active')).toHaveTextContent('Active1')
  })

  it('says how many are running in the app, with a moving dot', () => {
    desktop.jobs = [job(), job({ id: 'job-2', phase: 'converting', label: 'Clase 02.mp4' })]
    openPanel()

    expect(header()).toHaveTextContent('2 in the app')
    expect(screen.getByTestId('uploads-in-progress').querySelector('.animate-ping')).not.toBeNull()
  })

  it('a job that stopped reporting reads Interrupted and does not count as moving', () => {
    desktop.jobs = [job({ is_stalled: true })]
    openPanel()

    expect(within(appRows()[0]).getByText('Interrupted')).toBeInTheDocument()
    expect(header()).toHaveTextContent('1 in the app')
    expect(screen.queryByTestId('uploads-in-progress')).toBeNull()
  })

  it('a failed job goes to Failed with its reason, and Failed shows a red mark', () => {
    desktop.jobs = [job({ phase: 'failed', percent: null, error: 'No space left on device' })]
    openPanel()

    expect(appRows()).toHaveLength(0)
    expect(screen.getByTestId('failed-alert')).toHaveTextContent('!')
    expect(tab('Failed')).toHaveTextContent(/1$/)

    fireEvent.click(tab('Failed'))
    const [r] = appRows()
    expect(within(r).getByText('Failed')).toBeInTheDocument()
    expect(within(r).getByText('No space left on device')).toBeInTheDocument()
  })

  it('a cancelled job is listed on Failed as Cancelled, without the red mark', () => {
    desktop.jobs = [job({ phase: 'cancelled', percent: null })]
    openPanel()

    expect(screen.queryByTestId('failed-alert')).toBeNull()
    expect(tab('Failed')).toHaveTextContent(/1$/)

    fireEvent.click(tab('Failed'))
    const [r] = appRows()
    expect(within(r).getByText('Cancelled')).toBeInTheDocument()
  })

  it('a cancelled job next to a failed one: the mark counts the failure only', () => {
    desktop.jobs = [job({ phase: 'cancelled' }), job({ id: 'job-2', phase: 'failed', error: 'x' })]
    openPanel()
    expect(screen.getByTestId('failed-alert')).toBeInTheDocument()
    expect(tab('Failed')).toHaveTextContent(/2$/)
  })

  it('no red mark and no in-progress line when nothing failed or moves', () => {
    openPanel()
    expect(screen.queryByTestId('failed-alert')).toBeNull()
    expect(screen.queryByTestId('uploads-in-progress')).toBeNull()
  })

  it('the close button and the backdrop close the panel', () => {
    const { container } = openPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Close uploads' }))
    expect(useUploadsPanel.getState().open).toBe(false)
    expect(container).toBeEmptyDOMElement()
  })

  it('asks for the app queue only while the panel is open', () => {
    render(<UploadsPanel />)
    expect(desktop.enabled.every((on) => on === false)).toBe(true)
  })
})
