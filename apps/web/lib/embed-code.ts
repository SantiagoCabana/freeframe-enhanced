import { withBasePath } from '@/lib/base-path'

function attribute(value: string): string {
  return value.replace(/[&"<>]/g, (char) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[char]!)
}

export function embedCode(token: string, assetId: string, apiBase: string, webOrigin: string): string {
  const base = new URL(apiBase)
  base.pathname = `${base.pathname.replace(/\/$/, '')}/`
  const stream = new URL(`share/${encodeURIComponent(token)}/stream/${encodeURIComponent(assetId)}`, base).href
  const sdk = new URL(withBasePath('/freeframe-player.js'), webOrigin).href
  return `<video\n  controls\n  playsinline\n  data-freeframe-stream="${attribute(stream)}"\n></video>\n<script defer src="${attribute(sdk)}"></script>`
}
