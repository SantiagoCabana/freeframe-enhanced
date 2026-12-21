import { create } from 'zustand'

// Local preview only; no persistence until the color's sharing scope is decided.
export const useFolderColorPreview = create<{
  colors: Record<string, string>
  setColor: (id: string, color: string | null) => void
}>((set) => ({
  colors: {},
  setColor: (id, color) => set((state) => {
    const colors = { ...state.colors }
    if (color) colors[id] = color
    else delete colors[id]
    return { colors }
  }),
}))
