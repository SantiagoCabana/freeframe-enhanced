import { create } from 'zustand'

interface UploadsPanelState {
  open: boolean
  setOpen: (open: boolean) => void
  toggle: () => void
}

/** Whether the panel listing the desktop app's uploads is open. */
export const useUploadsPanel = create<UploadsPanelState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set((s) => ({ open: !s.open })),
}))
