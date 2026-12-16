import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
const patch = vi.fn()
vi.mock('@/lib/api', () => ({ api: { patch: (...args: unknown[]) => patch(...args) } }))
import { AssetTitleEditor } from '../asset-title-editor'

describe('asset title editor', () => {
  it('saves the trimmed name using the existing asset API', async () => {
    patch.mockResolvedValueOnce({})
    const onSaved = vi.fn()
    render(<AssetTitleEditor assetId="one" name="Anterior" onSaved={onSaved} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Opciones de Anterior' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Renombrar' }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Renombrar video' }), { target: { value: ' Nuevo ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Nuevo'))
    expect(patch).toHaveBeenCalledWith('/assets/one', { name: 'Nuevo' })
  })

  it('does not apply the name if the server refuses it', async () => {
    patch.mockRejectedValueOnce(new Error('forbidden'))
    const onSaved = vi.fn()
    render(<AssetTitleEditor assetId="one" name="Anterior" onSaved={onSaved} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Opciones de Anterior' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Renombrar' }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Renombrar video' }), { target: { value: 'Nuevo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByRole('status')).toHaveTextContent('No se pudo guardar')
    expect(onSaved).not.toHaveBeenCalled()
  })
})
