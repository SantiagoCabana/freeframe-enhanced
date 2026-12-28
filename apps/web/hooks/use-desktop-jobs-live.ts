'use client'

import * as React from 'react'
import { getAccessToken, refreshAccessToken } from '@/lib/auth'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'
const BACKOFF_STEPS = [1000, 2000, 4000, 8000, 16000, 30000]
const TOKEN_REASONS = new Set(['token_expired', 'token_revoked'])
export const DESKTOP_JOBS_CHANGED = 'desktop_jobs_changed'

/**
 * Avisa en cuanto la app de escritorio informa un cambio en su cola.
 *
 * Sin esto, la web solo se enteraba al siguiente sondeo (cada 15 s): cancelar
 * en la app tardaba hasta medio minuto en verse. El servidor anuncia por SSE
 * que algo cambió, sin datos; `onChange` vuelve a pedir `/me/desktop-jobs`,
 * que es quien decide qué puede ver cada cuenta. El sondeo sigue como
 * respaldo si la conexión en vivo se cae.
 */
export function useDesktopJobsLive(enabled: boolean, onChange: () => void): void {
  const onChangeRef = React.useRef(onChange)
  React.useEffect(() => {
    onChangeRef.current = onChange
  })

  React.useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return

    let es: EventSource | null = null
    let retryIndex = 0
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let destroyed = false
    let rejectedToken: string | null = null

    function scheduleReconnect() {
      const delay = BACKOFF_STEPS[Math.min(retryIndex, BACKOFF_STEPS.length - 1)]
      retryIndex++
      retryTimer = setTimeout(connect, delay)
    }

    async function connect() {
      if (destroyed) return
      let token = getAccessToken()
      if (token && token === rejectedToken) {
        token = await refreshAccessToken()
        if (destroyed) return
        if (!token) {
          scheduleReconnect()
          return
        }
      }
      const usedToken = token
      const base = typeof window !== 'undefined' ? window.location.origin : 'http://localhost'
      const url = new URL(`${API_URL}/events/desktop-jobs`, base)
      if (token) url.searchParams.set('token', token)

      es = new EventSource(url.toString())

      es.onopen = () => {
        if (destroyed) return
        // Lo que cambió mientras no había conexión no se anunció a nadie.
        if (retryIndex > 0) onChangeRef.current()
        retryIndex = 0
      }

      es.onerror = () => {
        if (destroyed) return
        es?.close()
        es = null
        scheduleReconnect()
      }

      es.addEventListener('revoked', (e: MessageEvent) => {
        if (destroyed) return
        let reason = ''
        try {
          reason = (JSON.parse(e.data) as { reason?: string }).reason ?? ''
        } catch {
          // se trata como acceso retirado
        }
        es?.close()
        es = null
        if (TOKEN_REASONS.has(reason)) {
          rejectedToken = usedToken
          scheduleReconnect()
        } else {
          destroyed = true
        }
      })

      es.addEventListener(DESKTOP_JOBS_CHANGED, () => {
        if (!destroyed) onChangeRef.current()
      })
    }

    void connect()

    return () => {
      destroyed = true
      if (retryTimer !== null) clearTimeout(retryTimer)
      es?.close()
    }
  }, [enabled])
}
