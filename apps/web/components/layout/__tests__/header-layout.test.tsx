import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@/test/render-with-locale'
import { Header } from '../header'
import { api, ApiError } from '@/lib/api'

vi.mock('next/navigation', () => ({ usePathname: () => '/projects' }))
vi.mock('@/components/shared/branding-provider', () => ({ useBranding: () => ({ orgName: 'FreeFrame' }) }))

describe('header layout', () => {
  it('explains when the API does not yet provide activity', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path) => {
      if (path === '/me/activity') throw new ApiError(404, 'Not found')
      return [] as never
    })
    render(<Header onSearchOpen={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Activity history is not yet available on this API.')
    vi.restoreAllMocks()
  })
  it('shows personal activity returned by the API', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path) => path === '/me/activity' ? [{ id: '1', action: 'thumbnail_changed', asset_name: 'Example', created_at: new Date().toISOString() }] as never : [] as never)
    render(<Header onSearchOpen={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(await screen.findByText('You changed a cover: Example')).toBeInTheDocument()
    vi.restoreAllMocks()
  })
  it('keeps branding and search in the top bar and navigation below', () => {
    const open = vi.fn()
    render(<Header onSearchOpen={open} />)
    const header = screen.getByRole('banner')
    expect(header).not.toContainElement(screen.queryByRole('link', { name: 'FreeFrame' }))
    fireEvent.click(screen.getByRole('button', { name: 'Search videos, folders and projects' }))
    expect(open).toHaveBeenCalledOnce()
    expect(header).toContainElement(screen.getByRole('navigation', { name: 'Breadcrumb' }))
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'View all' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Activity' })).toHaveClass('h-[min(40rem,80vh)]')
    fireEvent.click(screen.getByRole('button', { name: 'Close activity' }))
    expect(screen.queryByRole('heading', { name: 'Activity' })).not.toBeInTheDocument()
  })
})
