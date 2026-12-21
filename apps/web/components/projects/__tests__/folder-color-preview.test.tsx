import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/render-with-locale'
import { useFolderColorPreview } from '@/stores/folder-color-preview-store'
import type { Folder } from '@/types'

const data = vi.hoisted(() => ({ assets: [] as { id: string; name: string; asset_type: string; thumbnail_url: string }[] }))
vi.mock('swr', () => ({ default: (key: string | null) => ({ data: key ? data.assets : [] }) }))
import { FolderCard } from '../folder-card'

afterEach(() => { useFolderColorPreview.setState({ colors: {} }); data.assets = [] })

describe('folder color preview', () => {
  it.each(['Apply', 'Cancel', 'Automatic preview'])('does not open the folder when using %s or the color selector', async (action) => {
    const onOpen = vi.fn()
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    render(<div onClick={onOpen}><FolderCard folder={{ id: 'f', name: 'Folder', project_id: 'p', item_count: 0 } as Folder} /></div>)
    fireEvent.contextMenu(screen.getByText('Folder'))
    await user.click(await screen.findByRole('menuitem', { name: 'Change color' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByLabelText('Folder color'))
    await user.click(within(dialog).getByRole('button', { name: action }))
    expect(onOpen).not.toHaveBeenCalled()
    await user.click(screen.getByText('Folder'))
    expect(onOpen).toHaveBeenCalledOnce()
  })

  it.each([false, true])('shows automatic content and restores it after applying a color (content: %s)', async (hasVideo) => {
    data.assets = hasVideo ? [{ id: 'v', name: 'Video', asset_type: 'video', thumbnail_url: '/cover.jpg' }] : []
    const folder = { id: 'f', name: 'Folder', project_id: 'p', item_count: hasVideo ? 1 : 0 } as Folder
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    render(<FolderCard folder={folder} />)
    expect(!!screen.queryByAltText('Video')).toBe(hasVideo)
    expect(screen.queryByTestId('folder-color-preview')).toBeNull()
    fireEvent.contextMenu(screen.getByText('Folder'))
    await user.click(await screen.findByRole('menuitem', { name: 'Change color' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Folder color'), { target: { value: '#123456' } })
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }))
    expect(screen.getByTestId('folder-color-preview')).toHaveStyle({ backgroundColor: '#123456' })
    expect(screen.queryByAltText('Video')).toBeNull()
    fireEvent.contextMenu(screen.getByText('Folder'))
    await user.click(await screen.findByRole('menuitem', { name: 'Change color' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Automatic preview' }))
    expect(screen.queryByTestId('folder-color-preview')).toBeNull()
    expect(!!screen.queryByAltText('Video')).toBe(hasVideo)
  })

  it('does not change the applied color when cancelled', async () => {
    act(() => useFolderColorPreview.getState().setColor('f', '#123456'))
    render(<FolderCard folder={{ id: 'f', name: 'Folder', project_id: 'p', item_count: 0 } as Folder} />)
    fireEvent.contextMenu(screen.getByText('Folder'))
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    await user.click(await screen.findByRole('menuitem', { name: 'Change color' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Folder color'), { target: { value: '#abcdef' } })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByTestId('folder-color-preview')).toHaveStyle({ backgroundColor: '#123456' })
  })
})
