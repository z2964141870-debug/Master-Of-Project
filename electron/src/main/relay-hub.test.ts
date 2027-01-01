import { it, expect } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { AgentServerClient } from './server-client'

it('supports full Relay Hub CRUD, test, and HTTP confirm apply without leaking api keys', async () => {
  const relay = {
    id: 'relay-1',
    name: 'Demo Relay',
    backend: 'claude',
    base_url: 'https://relay.invalid',
    host: 'relay.invalid',
    insecure: false,
    has_api_key: true,
    key_hint: 'sk-…1234',
    model: 'claude-sonnet-4-5',
    protocol: 'anthropic',
    auth_header: 'bearer',
    notes: '',
    updated_at: '2027-01-01T00:00:00Z',
    active: false
  }
  const server = createServer(async (req, res) => {
    expect(req.headers['x-agentsdock-token']).toBe('synthetic-admin')
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET' && req.url === '/api/admin/relays') {
      res.end(JSON.stringify({ revision: 1, relays: [relay], active_by_backend: {} }))
    } else if (req.method === 'POST' && req.url === '/api/admin/relays') {
      res.statusCode = 201
      res.end(JSON.stringify({ revision: 2, relay }))
    } else if (req.method === 'PUT' && req.url === '/api/admin/relays/relay-1') {
      res.end(JSON.stringify({ revision: 3, relay: { ...relay, name: 'Renamed' } }))
    } else if (req.method === 'POST' && req.url === '/api/admin/relays/relay-1/test') {
      res.end(JSON.stringify({ status: 'verified' }))
    } else if (req.method === 'POST' && req.url === '/api/admin/relays/relay-1/apply') {
      res.end(JSON.stringify({ status: 'verified' }))
    } else if (req.method === 'DELETE' && req.url === '/api/admin/relays/relay-1') {
      res.end(JSON.stringify({ revision: 4, deleted: true }))
    } else {
      res.statusCode = 404
      res.end('{}')
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const client = new AgentServerClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'synthetic-admin')
  try {
    expect(await client.relayHub({ kind: 'list' })).toEqual({ revision: 1, relays: [relay], active_by_backend: {} })
    expect(await client.relayHub({ kind: 'create', input: { name: 'Demo Relay', backend: 'claude', base_url: 'https://relay.invalid', api_key: 'sk-test1234', model: 'claude-sonnet-4-5' } }))
      .toEqual({ revision: 2, relay })
    expect(await client.relayHub({ kind: 'update', id: 'relay-1', input: { name: 'Renamed' } }))
      .toEqual({ revision: 3, relay: { ...relay, name: 'Renamed' } })
    expect(await client.relayHub({ kind: 'test', id: 'relay-1' })).toEqual({ status: 'verified' })
    expect(await client.relayHub({ kind: 'apply', id: 'relay-1', confirm_http: false })).toEqual({ status: 'verified' })
    expect(await client.relayHub({ kind: 'delete', id: 'relay-1' })).toEqual({ revision: 4, deleted: true })
    await expect(client.relayHub({ kind: 'delete', id: '../bad' })).rejects.toThrow('RELAY_ID_INVALID')
  } finally {
    client.dispose()
    server.closeAllConnections()
    server.close()
  }
})
