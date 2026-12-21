import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MoveToDialog } from '../move-to-dialog'

describe('move dialog', () => {
  it('allows keyboard-accessible folder navigation and selects a destination', () => {
    const onMove = vi.fn()
    render(<MoveToDialog open onOpenChange={vi.fn()} projectName="Project" currentFolderId={null} tree={[{ id: 'folder', name: 'Folder', children: [] } as never]} onMove={onMove} />)
    expect(screen.getByRole('dialog', { name: 'Move to folder' })).toHaveClass('h-[min(24rem,calc(100dvh-2rem))]')
    fireEvent.click(screen.getByRole('button', { name: 'Folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move here' }))
    expect(onMove).toHaveBeenCalledWith('folder')
  })
})
