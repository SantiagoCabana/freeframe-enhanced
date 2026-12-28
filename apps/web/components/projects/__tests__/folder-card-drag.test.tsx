/**
 * Folder cards in the grid: preview shape, and files dragged onto them.
 *
 * Uploads happen in the desktop app, so a folder card never takes a file. It
 * still prevents the browser's own handling, which would open the file in the
 * tab and lose the page.
 */
import { describe, expect, it, vi } from 'vitest'
import { screen, fireEvent } from '@testing-library/react'
import { render } from '@/test/render-with-locale'

vi.mock('swr', () => ({ default: () => ({ data: [] }) }))

import { FolderCard } from '../folder-card'
import type { Folder } from '@/types'

const folder = { id: 'cuts', name: 'Cuts', project_id: 'p1', parent_id: null, item_count: 0 } as unknown as Folder

describe('a folder card', () => {
  it.each([['landscape', 'aspect-video'], ['square', 'aspect-square'], ['portrait', 'aspect-[3/4]']] as const)(
    'uses the selected %s aspect ratio for folder previews', (aspectRatio, expected) => {
      const { container } = render(<FolderCard folder={folder} aspectRatio={aspectRatio} />)
      expect(container.querySelector(`.${CSS.escape(expected)}`)).toBeInTheDocument()
    },
  )

  it('refuses a file dragged from the computer without letting the browser open it', () => {
    const onDropItems = vi.fn()
    render(<FolderCard folder={folder} onDropItems={onDropItems} />)
    const dataTransfer = { types: ['Files'], files: [new File(['x'], 'a.mov')], dropEffect: 'copy', getData: () => '' }

    const over = fireEvent.dragOver(screen.getByText('Cuts'), { dataTransfer })
    expect(over).toBe(false) // default prevented
    expect(dataTransfer.dropEffect).toBe('none')

    const drop = fireEvent.drop(screen.getByText('Cuts'), { dataTransfer })
    expect(drop).toBe(false)
    expect(onDropItems).not.toHaveBeenCalled()
  })
})
