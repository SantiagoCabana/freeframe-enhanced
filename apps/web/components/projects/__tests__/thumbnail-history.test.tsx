import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render as baseRender, screen, waitFor } from '@testing-library/react'
import { NextIntlClientProvider } from 'next-intl'
import messages from '@/messages/es.json'
import type { ReactElement } from 'react'

const render = (element: ReactElement) => baseRender(<NextIntlClientProvider locale="es" messages={messages}>{element}</NextIntlClientProvider>)

const post = vi.fn()
const upload = vi.fn()
const mutate = vi.fn()
const drawImage = vi.fn()
vi.mock('swr', () => ({ default: () => ({ data: { thumbnails: [
  { id: 'current', url: '/current.jpg', is_active: true },
  { id: 'other', url: '/other.jpg', is_active: false },
] }, mutate }) }))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), post: (...args: unknown[]) => post(...args), upload: (...args: unknown[]) => upload(...args) } }))
import { ThumbnailHistory } from '../thumbnail-history'

beforeEach(() => {
  upload.mockReset()
  mutate.mockReset()
  mutate.mockResolvedValue({ thumbnails: [{ id: 'new', url: '/new.jpg', is_active: true }] })
  drawImage.mockClear()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(new Blob(['crop'], { type: 'image/jpeg' })))
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('saved cover selection', () => {
  it('shows the active cover only once when history contains it', () => {
    render(<ThumbnailHistory assetId="asset" currentUrl="https://example.test/cover.jpg" />)
    expect(screen.getByLabelText('Añadir portada')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Portada actual' })).toBeInTheDocument()
    expect(screen.queryByAltText('Portada actual del video')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Portada actual' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText('Actual')).not.toBeInTheDocument()
  })
  it('uploads an image and refreshes the cover history', async () => {
    upload.mockResolvedValueOnce({})
    const onChanged = vi.fn()
    render(<ThumbnailHistory assetId="asset" onChanged={onChanged} />)
    const file = new File(['image'], 'cover.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('Añadir portada'), { target: { files: [file] } })
    expect(screen.getByRole('dialog', { name: 'Vista previa de la portada' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cuadrada 1:1' }))
    expect(screen.getByTestId('cover-guide-square')).toHaveClass('w-[56.25%]')
    expect(screen.getByTestId('cover-guide-square').firstElementChild).toHaveClass('inset-0')
    expect(screen.queryByTestId('cover-guide-portrait')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Vertical 3:4' }))
    expect(screen.getByTestId('cover-guide-portrait')).toHaveClass('w-[42.1875%]')
    expect(screen.getByTestId('cover-guide-portrait').firstElementChild).toHaveClass('inset-0')
    expect(screen.queryByTestId('cover-guide-square')).not.toBeInTheDocument()
    const source = document.querySelector('img[src="blob:preview"]') as HTMLImageElement
    Object.defineProperties(source, { naturalWidth: { value: 1920 }, naturalHeight: { value: 1080 } })
    fireEvent.load(source)
    fireEvent.change(screen.getByLabelText('Zoom'), { target: { value: '2' } })
    expect(drawImage).toHaveBeenLastCalledWith(source, 480, 270, 960, 540, 0, 0, 1280, 720)
    expect(upload).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar portada' }))
    await waitFor(() => expect(upload).toHaveBeenCalled())
    expect(upload.mock.calls.at(-1)?.[0]).toBe('/hls-ingest/assets/asset/thumbnail/upload')
    expect(upload.mock.calls.at(-1)?.[1].get('file')).toMatchObject({ name: 'cover.jpg', type: 'image/jpeg' })
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith('/new.jpg'))
  })

  it('cancels a preview without uploading', () => {
    upload.mockClear()
    render(<ThumbnailHistory assetId="asset" />)
    fireEvent.change(screen.getByLabelText('Añadir portada'), { target: { files: [new File(['x'], 'x.png', { type: 'image/png' })] } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview')
    expect(upload).not.toHaveBeenCalled()
  })

  it('rejects unsupported files without uploading', async () => {
    upload.mockClear()
    render(<ThumbnailHistory assetId="asset" />)
    fireEvent.change(screen.getByLabelText('Añadir portada'), { target: { files: [new File(['x'], 'x.svg', { type: 'image/svg+xml' })] } })
    expect(screen.getByRole('status')).toHaveTextContent('Selecciona una imagen')
    expect(screen.queryByRole('button', { name: 'Aplicar portada' })).not.toBeInTheDocument()
    expect(upload).not.toHaveBeenCalled()
  })
  it('activates an existing cover and refreshes the history', async () => {
    post.mockResolvedValueOnce({})
    render(<ThumbnailHistory assetId="asset" />)
    expect(screen.getByRole('button', { name: 'Portada actual' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Activar portada' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/hls-ingest/assets/asset/thumbnail/activate', { thumbnail_id: 'other' }))
    expect(mutate).toHaveBeenCalled()
    expect(screen.queryByText('Portada actualizada.')).not.toBeInTheDocument()
  })

  it('reports a failed activation', async () => {
    post.mockRejectedValueOnce(new Error('failed'))
    render(<ThumbnailHistory assetId="asset" />)
    fireEvent.click(screen.getByRole('button', { name: 'Activar portada' }))
    expect(await screen.findByRole('status')).toHaveTextContent('No se pudo cambiar')
  })
})
