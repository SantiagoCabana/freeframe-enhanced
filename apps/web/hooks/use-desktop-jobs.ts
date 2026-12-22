'use client'

import useSWR from "swr"
import { api } from "@/lib/api"
import type { DesktopJob } from "@/types"

/** Cada cuánto se vuelve a preguntar por la cola de los equipos del proyecto.
 *  La app de escritorio informa cada 15 s, así que pedirlo más seguido solo
 *  repetiría la misma respuesta. */
const REFRESH_MS = 15000

/**
 * Lo que los equipos del proyecto están convirtiendo y subiendo ahora mismo.
 *
 * Publicar desde la aplicación de escritorio ocurre en la máquina de quien
 * sube: puede durar horas y, hasta ahora, el resto del proyecto no veía nada.
 * Esta lista es lo que permite saber que un vídeo viene en camino sin tener
 * que preguntarle a nadie.
 */
export function useDesktopJobs(projectId: string | null | undefined) {
  const { data, error, isLoading, mutate } = useSWR<DesktopJob[]>(
    projectId ? `/projects/${projectId}/desktop-jobs` : null,
    (key: string) => api.get<DesktopJob[]>(key),
    {
      refreshInterval: REFRESH_MS,
      // La cola cambia sola mientras la miras: conviene refrescarla al volver
      // a la pestaña, pero sin vaciar la lista mientras llega la respuesta.
      revalidateOnFocus: true,
      keepPreviousData: true,
    },
  )

  return {
    jobs: data ?? [],
    isLoading,
    error,
    mutateDesktopJobs: mutate,
  }
}
