import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const sdk = readFileSync(resolve(process.cwd(), 'public/freeframe-player.js'), 'utf8')

describe('external FreeFrame player', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    delete (window as any).FreeFramePlayer
    delete (window as any).Hls
    vi.restoreAllMocks()
  })

  it('resolves a stream and attaches a native source only once', async () => {
    const video = document.createElement('video')
    video.dataset.freeframeStream = 'https://api.example/share/token/stream/asset'
    const fetcher = vi.spyOn(window, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ url: '/video.mp4', thumbnail_url: '/poster.jpg' }) } as Response)
    window.eval(sdk)
    await (window as any).FreeFramePlayer.attach(video)
    await (window as any).FreeFramePlayer.attach(video)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(video.src).toBe('https://api.example/video.mp4')
    expect(video.poster).toBe('https://api.example/poster.jpg')
  })

  it('reports a failed request and permits a retry', async () => {
    const video = document.createElement('video')
    video.dataset.freeframeStream = 'https://api.example/share/token/stream/asset'
    vi.spyOn(window, 'fetch').mockResolvedValueOnce({ ok: false } as Response).mockResolvedValueOnce({ ok: true, json: async () => ({ url: '/video.mp4' }) } as Response)
    const error = vi.fn()
    video.addEventListener('freeframeerror', error)
    window.eval(sdk)
    await expect((window as any).FreeFramePlayer.attach(video)).rejects.toThrow()
    expect(error).toHaveBeenCalledOnce()
    await expect((window as any).FreeFramePlayer.attach(video)).resolves.toBeNull()
  })

  it('resolves relative media URLs through the API proxy prefix', async () => {
    const video = document.createElement('video')
    video.dataset.freeframeStream = 'https://web.example/api/share/token/stream/asset'
    vi.spyOn(window, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ url: '/video.mp4' }) } as Response)
    window.eval(sdk)
    await (window as any).FreeFramePlayer.attach(video)
    expect(video.src).toBe('https://web.example/api/video.mp4')
  })
})
