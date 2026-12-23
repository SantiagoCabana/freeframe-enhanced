'use client'

import useSWR from "swr"
import { api } from "@/lib/api"
import type { DesktopJob } from "@/types"

/** Cada cuánto se vuelve a preguntar por la cola de los equipos. La app de
 *  escritorio informa cada 15 s, así que pedirlo más seguido solo repetiría la
 *  misma respuesta. */
const REFRESH_MS = 15000

const ACTIVE = new Set<DesktopJob['phase']>(['waiting', 'converting', 'uploading'])

/** En camino: esperando turno, convirtiéndose o subiendo. */
export function isDesktopJobActive(job: DesktopJob): boolean {
  return ACTIVE.has(job.phase)
}

/** Algo se mueve de verdad: un trabajo activo cuyo equipo sigue informando. */
export function isDesktopJobMoving(job: DesktopJob): boolean {
  return isDesktopJobActive(job) && !job.is_stalled
}

/**
 * Lo que la aplicación de escritorio está convirtiendo y subiendo, en todos
 * los proyectos que la cuenta puede ver.
 *
 * Publicar desde la app ocurre en la máquina de quien sube y puede durar
 * horas; esta lista es lo que permite saber desde la web que un vídeo viene en
 * camino, quién lo sube y a dónde. Los fallidos y cancelados llegan durante
 * 24 h para que se pueda leer el motivo.
 *
 * Una sola clave SWR: la barra lateral y el panel de Subidas comparten la
 * misma petición.
 */
export function useDesktopJobs(enabled = true) {
  const { data, error, isLoading, mutate } = useSWR<DesktopJob[]>(
    enabled ? "/me/desktop-jobs" : null,
    (key: string) => api.get<DesktopJob[]>(key),
    {
      refreshInterval: REFRESH_MS,
      // La cola cambia sola mientras la miras: conviene refrescarla al volver
      // a la pestaña, pero sin vaciar la lista mientras llega la respuesta.
      revalidateOnFocus: true,
      keepPreviousData: true,
      shouldRetryOnError: false,
    },
  )

  return {
    jobs: Array.isArray(data) ? data : [],
    isLoading: Boolean(isLoading),
    error,
    mutateDesktopJobs: mutate,
  }
}
