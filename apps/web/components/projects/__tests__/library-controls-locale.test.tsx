import { fireEvent, render, screen } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import { describe, expect, it } from 'vitest'
import es from '@/messages/es.json'
import en from '@/messages/en.json'
import { SortPopover } from '../sort-popover'
import { AppearancePopover } from '../appearance-popover'

describe('library controls language', () => {
  it('updates labels without remounting controls when the language changes', () => {
    const { rerender } = render(<NextIntlClientProvider locale="en" messages={en}><SortPopover /><AppearancePopover /></NextIntlClientProvider>)
    expect(screen.getByText('Sorted by')).toBeInTheDocument()
    rerender(<NextIntlClientProvider locale="es" messages={es}><SortPopover /><AppearancePopover /></NextIntlClientProvider>)
    expect(screen.getByText('Ordenar por')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Apariencia/ }))
    expect(screen.queryByText('Diseño')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Horizontal' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Vertical' })).toBeInTheDocument()
  })
})
