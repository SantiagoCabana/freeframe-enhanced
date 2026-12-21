import { render, screen } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { describe, expect, it, vi } from 'vitest'
import messages from '@/messages/es.json'
import { CommandPalette } from '../command-palette'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('swr', () => ({ default: () => ({ data: [] }) }))

describe('search palette', () => {
  it('uses Spanish and does not offer web uploads', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    Element.prototype.scrollIntoView = vi.fn()
    render(<NextIntlClientProvider locale="es" messages={messages}><CommandPalette open onOpenChange={() => {}} /></NextIntlClientProvider>)
    expect(screen.getByPlaceholderText('Buscar proyectos, carpetas o videos…')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toHaveClass('h-[min(32rem,calc(100dvh-2rem))]')
    expect(screen.getByRole('listbox')).toHaveClass('overflow-y-auto')
    expect(screen.getByText('Navegación')).toBeInTheDocument()
    expect(screen.queryByText('Upload Asset')).not.toBeInTheDocument()
    vi.unstubAllGlobals()
  })
})
