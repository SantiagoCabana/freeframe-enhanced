import { describe, expect, it } from 'vitest'
import { embedCode } from '../embed-code'

describe('embed code', () => {
  it('generates a short external-script snippet with an escaped stream URL', () => {
    const html = embedCode('token"<', 'asset', 'https://api.example/', 'https://web.example')
    expect(html).toContain('data-freeframe-stream="https://api.example/share/token%22%3C/stream/asset"')
    expect(html).toContain('<video\n  controls\n  playsinline\n')
    expect(html).toContain('<script defer src="https://web.example/freeframe-player.js"></script>')
    expect(html).not.toContain('(async function')
  })

  it('retains an API proxy path', () => {
    expect(embedCode('token', 'asset', 'https://web.example/api', 'https://web.example')).toContain('https://web.example/api/share/token/stream/asset')
  })
})
