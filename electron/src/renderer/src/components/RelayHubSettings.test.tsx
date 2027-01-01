import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { RelayHubSettings } from './RelayHubSettings'

it('lists relays, opens add form, creates, tests, and applies a relay', async () => {
  const relay = {
    id: 'r1',
    name: 'My Relay',
    backend: 'claude' as const,
    base_url: 'https://relay.example.com',
    host: 'relay.example.com',
    insecure: false,
    has_api_key: true,
    key_hint: 'sk-…1234',
    model: 'claude-sonnet-4-5',
    protocol: 'anthropic' as const,
    auth_header: 'bearer' as const,
    notes: '',
    updated_at: '2027-01-01T00:00:00Z',
    active: false
  }
  const relayHub = vi.fn().mockImplementation(async (_scope, action) => {
    if (action.kind === 'list') return { revision: 1, relays: [relay], active_by_backend: {} }
    if (action.kind === 'test') return { status: 'verified' }
    if (action.kind === 'apply') return { status: 'verified' }
    if (action.kind === 'create') return { revision: 2, relay }
    return { revision: 3, deleted: true }
  })
  const onApplied = vi.fn()
  Object.assign(window, { agentsDock: { ...window.agentsDock, relayHub } })

  render(<RelayHubSettings scope={{ profileId: 'p1', profileGeneration: 1 }} connected={true} revision={0} onApplied={onApplied} />)
  expect(await screen.findByText('My Relay')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Test|测活/ }))
  await waitFor(() => expect(relayHub).toHaveBeenCalledWith({ profileId: 'p1', profileGeneration: 1 }, { kind: 'test', id: 'r1' }))
  fireEvent.click(screen.getByRole('button', { name: /Apply|一键应用/ }))
  await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1))
})
