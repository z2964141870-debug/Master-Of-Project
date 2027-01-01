import { render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { extractMarkdownHeadings, WorkspaceImageViewer } from './WorkspaceEditor'

describe('scientific reading UX', () => {
  it('extracts H1-H3 headings while ignoring fenced code blocks', () => {
    const md = [
      '# Overview',
      'Some intro text',
      '```bash',
      '# not a heading',
      '## also ignored',
      '```',
      '## Setup `fast`',
      '### Step 1',
      '#### Too deep'
    ].join('\n')
    expect(extractMarkdownHeadings(md)).toEqual([
      { level: 1, text: 'Overview', index: 0 },
      { level: 2, text: 'Setup fast', index: 1 },
      { level: 3, text: 'Step 1', index: 2 }
    ])
  })

  it('supports image zoom in, zoom out, 100%, and fit reset', () => {
    render(<WorkspaceImageViewer source="agentsdock-media://test/plot.png" label="plot.png" />)
    const label = () => document.querySelector('.workspace-editor-image-zoom-label')?.textContent
    fireEvent.click(screen.getByRole('button', { name: /Zoom in|放大/ }))
    expect(label()).toBe('125%')
    fireEvent.click(screen.getByRole('button', { name: /Zoom out|缩小/ }))
    expect(label()).toBe('100%')
    fireEvent.click(screen.getByRole('button', { name: /Fit|适配窗口/ }))
    expect(label()).toMatch(/Fit|适配/)
  })
})
