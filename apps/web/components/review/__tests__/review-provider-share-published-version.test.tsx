import React from 'react'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { useReviewStore } from '@/stores/review-store'
import { ReviewProvider, useReview } from '../review-provider'

// A share link plays the version the owner published, which need not be the newest
// one in a "Show all versions" list. The player must start on the version the stream
// endpoint served instead of jumping to the top of the list.

function respond(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) }
}

const streamed: string[] = []

beforeEach(() => {
  useReviewStore.getState().reset()
  streamed.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/share/tok/stream/a1')) {
      streamed.push(url)
      return respond(200, { url: 'https://media.test/v1.m3u8', asset_type: 'video', name: 'Clip', version_id: 'v1' })
    }
    if (url.includes('/share/tok/assets/a1/versions')) {
      return respond(200, [
        { id: 'v2', version_number: 2, processing_status: 'ready', created_at: '2026-12-20T00:00:00Z', is_published: false },
        { id: 'v1', version_number: 1, processing_status: 'ready', created_at: '2026-12-01T00:00:00Z', is_published: true },
      ])
    }
    return respond(200, [])
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ReviewProvider on a share link with several versions', () => {
  it('starts on the published version the stream served', async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ReviewProvider assetId="a1" shareToken="tok">{children}</ReviewProvider>
    )
    const { result } = renderHook(() => useReview(), { wrapper })
    await waitFor(() => expect(result.current.versions).toHaveLength(2))
    await waitFor(() => expect(useReviewStore.getState().currentVersion?.id).toBe('v1'))
    expect(useReviewStore.getState().currentVersion?.is_published).toBe(true)
    const asset = result.current.asset as { stream_url?: string } | null
    expect(asset?.stream_url).toBe('https://media.test/v1.m3u8')
    expect(streamed.some((u) => u.includes('version_id=v2'))).toBe(false)
  })
})
