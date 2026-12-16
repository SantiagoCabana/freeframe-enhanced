import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('@/components/shared/branding-provider', () => ({ useBranding: () => ({ poweredByFreeframe: true, orgName: 'FreeFrame' }) }))
import { PoweredByBadge } from '../powered-by-badge'

describe('fork attribution', () => {
  it('shows the vector mark and the fork name', () => {
    const { container } = render(<PoweredByBadge />)
    expect(screen.getByText('FreeFrame Enhanced')).toBeInTheDocument()
    expect(screen.queryByText(/powered by/i)).not.toBeInTheDocument()
    expect(container.querySelector('img')).toHaveAttribute('src', '/logo-mark.svg')
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://github.com/SantiagoCabana/freeframe-enhanced')
  })
})
