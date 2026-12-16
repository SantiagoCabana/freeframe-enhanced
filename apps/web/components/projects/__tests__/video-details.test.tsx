import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render as baseRender, screen, waitFor } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import messages from '@/messages/es.json'
import type { ReactElement } from 'react'

const render = (element: ReactElement) => baseRender(<NextIntlClientProvider locale="es" messages={messages}>{element}</NextIntlClientProvider>)
import type { AssetResponse } from '@/types'

const patch = vi.fn()
vi.mock('@/lib/api', () => ({ api: { patch: (...args: unknown[]) => patch(...args) } }))
vi.mock('../thumbnail-history', () => ({ ThumbnailHistory: () => <div>Portadas</div> }))
import { VideoDetails } from '../video-details'

const asset = { id: 'one', asset_type: 'video', description: 'Original' } as AssetResponse

describe('video details', () => {
  it('saves the description using the existing asset API', async () => {
    patch.mockResolvedValueOnce({})
    render(<VideoDetails asset={asset} version={null} canEdit />)
    fireEvent.change(screen.getByLabelText('Descripción'), { target: { value: 'Actualizada' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar descripción' }))
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/assets/one', { description: 'Actualizada' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Descripción guardada')
  })

  it('does not offer editing or cover activation to viewers', () => {
    render(<VideoDetails asset={asset} version={null} canEdit={false} />)
    expect(screen.getByLabelText('Descripción')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Guardar descripción' })).toBeNull()
    expect(screen.queryByText('Portadas')).toBeNull()
  })
})
