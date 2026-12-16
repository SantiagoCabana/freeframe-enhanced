import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { LocaleProvider } from '@/components/shared/locale-provider'
import { LanguageDialog } from '../language-dialog'

describe('language dialog', () => {
  it('searches and changes language without an automatic option', () => {
    const close = vi.fn()
    render(<LocaleProvider initialLocale="en"><LanguageDialog open onOpenChange={close} /></LocaleProvider>)
    expect(screen.queryByText('Choose the language for this browser.')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog')).toHaveClass('h-80')
    expect(screen.queryByText(/browser language/i)).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search languages' }), { target: { value: 'español' } })
    expect(screen.queryByRole('button', { name: 'English' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Español' }))
    expect(document.documentElement.lang).toBe('es')
    expect(document.cookie).toContain('ff_locale=es')
    expect(close).toHaveBeenCalledWith(false)
  })
})
