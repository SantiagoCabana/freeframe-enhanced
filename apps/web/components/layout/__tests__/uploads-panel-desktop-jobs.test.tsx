/**
 * What the desktop app is converting and uploading shows in the Uploads panel,
 * next to this browser's own uploads: on Active while it is on its way, on
 * Failed for a day when it went wrong, never on Complete. The rows are short
 * (the video, where it goes, who sends it) and offer no actions: the work
 * happens on someone else's machine.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, within, fireEvent } from '@testing-library/react'
import { render } from '@/test/render-with-locale'
import type { DesktopJob } from '@/types'

vi.stubGlobal(
  'IntersectionObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  api: { post: vi.fn(), get: vi.fn().mockResolvedValue([]), patch: vi.fn() },
}))
vi.mock('swr', () => ({ default: () => ({ data: undefined }), mutate: vi.fn() }))

const desktop = vi.hoisted(() => ({ jobs: [] as DesktopJob[], enabled: [] as boolean[] }))
vi.mock('@/hooks/use-desktop-jobs', async (orig) => ({
  ...(await orig<typeof import('@/hooks/use-desktop-jobs')>()),
  useDesktopJobs: (enabled = true) => {
    desktop.enabled.push(enabled)
    return { jobs: enabled ? desktop.jobs : [], isLoading: false, error: undefined, mutateDesktopJobs: vi.fn() }
  },
}))

import { UploadsPanel } from '../uploads-panel'
import { useUploadStore } from '@/stores/upload-store'
import { signInAs, row } from '@/test/upload-session'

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

const appRows = () => screen.queryAllByTestId('desktop-job-row')
const tab = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })
const header = () => screen.getByRole('heading', { name: /^Uploads/ })

function openPanel() {
  useUploadStore.setState({ panelOpen: true, historyLoaded: true, historyHasMore: false })
  return render(<UploadsPanel />)
}

beforeEach(() => {
  desktop.jobs = []
  desktop.enabled = []
  window.localStorage.clear()
  useUploadStore.setState({ files: [], panelOpen: false, historyLoaded: true, historyHasMore: false })
  signInAs('user-1')
})

describe('desktop app work in the Uploads panel', () => {
  it('has no All tab: Active, Complete and Failed, opening on Active', () => {
    openPanel()
    expect(screen.queryByRole('button', { name: /^All/ })).toBeNull()
    expect(tab('Active')).toBeInTheDocument()
    expect(tab('Complete')).toBeInTheDocument()
    expect(tab('Failed')).toBeInTheDocument()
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

  it('a failed browser upload also lights the red mark', () => {
    useUploadStore.setState({ files: [row({ id: 'x', status: 'failed', error: 'No' })] })
    openPanel()
    expect(screen.getByTestId('failed-alert')).toBeInTheDocument()
  })

  it('no red mark and no in-progress line when nothing failed or moves', () => {
    openPanel()
    expect(screen.queryByTestId('failed-alert')).toBeNull()
    expect(screen.queryByTestId('uploads-in-progress')).toBeNull()
  })

  it('app jobs never show on Complete', () => {
    desktop.jobs = [job(), job({ id: 'job-2', phase: 'cancelled' })]
    openPanel()
    fireEvent.click(tab('Complete'))
    expect(appRows()).toHaveLength(0)
  })

  it('asks for the app queue only while the panel is open', () => {
    useUploadStore.setState({ panelOpen: false })
    render(<UploadsPanel />)
    expect(desktop.enabled.every((on) => on === false)).toBe(true)
  })
})
