/**
 * Cancelling or finishing in the desktop app shows on the web within a second
 * or two: the server announces that the queue changed and the web asks again.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useDesktopJobsLive, DESKTOP_JOBS_CHANGED } from '../use-desktop-jobs-live'

const auth = vi.hoisted(() => ({
  getAccessToken: vi.fn((): string | null => 'tok-1'),
  refreshAccessToken: vi.fn(async (): Promise<string | null> => 'tok-2'),
}))
vi.mock('@/lib/auth', () => auth)

class FakeEventSource {
  static instances: FakeEventSource[] = []
  url: string
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  listeners: Record<string, ((e: MessageEvent) => void)[]> = {}
  closed = false

  constructor(url: string) {
    this.url = url
    FakeEventSource.instances.push(this)
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    ;(this.listeners[type] ??= []).push(fn)
  }
  close() {
    this.closed = true
  }
  emit(type: string, data: unknown = {}) {
    this.listeners[type]?.forEach((fn) => fn({ data: JSON.stringify(data) } as MessageEvent))
  }
}

const last = () => FakeEventSource.instances[FakeEventSource.instances.length - 1]

beforeEach(() => {
  FakeEventSource.instances = []
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.useFakeTimers()
  auth.getAccessToken.mockReturnValue('tok-1')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useDesktopJobsLive', () => {
  it('listens on the account channel with the session token', () => {
    renderHook(() => useDesktopJobsLive(true, () => {}))
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(last().url).toContain('/events/desktop-jobs')
    expect(last().url).toContain('token=tok-1')
  })

  it('asks again each time the app reports a change', () => {
    const onChange = vi.fn()
    renderHook(() => useDesktopJobsLive(true, onChange))
    act(() => last().emit(DESKTOP_JOBS_CHANGED))
    act(() => last().emit(DESKTOP_JOBS_CHANGED))
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('does nothing while signed out', () => {
    renderHook(() => useDesktopJobsLive(false, () => {}))
    expect(FakeEventSource.instances).toHaveLength(0)
  })

  it('reconnects after a drop and catches up on what it missed', async () => {
    const onChange = vi.fn()
    renderHook(() => useDesktopJobsLive(true, onChange))
    const first = last()
    act(() => first.onopen?.())
    expect(onChange).not.toHaveBeenCalled()

    act(() => first.onerror?.())
    expect(first.closed).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(FakeEventSource.instances).toHaveLength(2)

    act(() => last().onopen?.())
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('an expired token is refreshed before reconnecting', async () => {
    renderHook(() => useDesktopJobsLive(true, () => {}))
    act(() => last().emit('revoked', { reason: 'token_expired' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(auth.refreshAccessToken).toHaveBeenCalled()
    expect(last().url).toContain('token=tok-2')
  })

  it('access taken away stops for good', async () => {
    renderHook(() => useDesktopJobsLive(true, () => {}))
    act(() => last().emit('revoked', { reason: 'access_revoked' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('closes the connection on unmount', () => {
    const { unmount } = renderHook(() => useDesktopJobsLive(true, () => {}))
    unmount()
    expect(last().closed).toBe(true)
  })
})
