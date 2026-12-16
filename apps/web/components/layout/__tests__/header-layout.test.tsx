import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@/test/render-with-locale'
import { Header } from '../header'

vi.mock('next/navigation', () => ({ usePathname: () => '/projects' }))
vi.mock('@/components/shared/branding-provider', () => ({ useBranding: () => ({ orgName: 'FreeFrame' }) }))

describe('header layout', () => {
  it('keeps branding and search in the top bar and navigation below', () => {
    const open = vi.fn()
    render(<Header onSearchOpen={open} />)
    const header = screen.getByRole('banner')
    expect(header).not.toContainElement(screen.queryByRole('link', { name: 'FreeFrame' }))
    fireEvent.click(screen.getByRole('button', { name: 'Search videos, folders and projects' }))
    expect(open).toHaveBeenCalledOnce()
    expect(header).toContainElement(screen.getByRole('navigation', { name: 'Breadcrumb' }))
  })
})
