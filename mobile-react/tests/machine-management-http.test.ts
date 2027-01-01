import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { AgentServerClient, AgentServerClientUnvalidatedError, ServerError } from '../src/api/AgentServerClient'
import { readHardware, readInventory, filterProjects, readManager, readHandoff } from '../src/lib/machine-management'

const common = { version: 1, read_only: true, generated_at: '2027-01-01T01:02:03.342156Z' }
const inventory = {
  ...common, machine: { hostname: 'synthetic' }, scan: { truncated: false },
  projects: [{ name: 'Demo', path: '/tmp/mock', markers: ['pyproject.toml'], git_branch: 'release', dirty: true }],
}
const hardware = {
  ...common, gpus: [{ name: 'test', utilization_percent: 81, memory_used_mib: 912 }], processes: [],
  summary: { training_process_count: 1 }, cpu: { load1: 0.25 }, memory: { used_percent: 33 },
}

test('real loopback GETs use native auth and validate identity before reading', async t => {
  const seen: unknown[] = []
  let status = 200
  const server = createServer((request, response) => {
    seen.push([request.method, request.url, request.headers['x-agentsdock-token'], request.headers['x-zenithdock-token']])
    response.writeHead(status, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(status === 200 ? (request.url!.includes('inventory') ? inventory : hardware) : { detail: 'synthetic' }))
  }).listen(0, '127.0.0.1')
  t.after(() => { server.closeAllConnections(); server.close() })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const client = new AgentServerClient('http://127.0.0.1:' + address.port, 'test-only', { requireValidation: true })
  await assert.rejects(client.managementInventory(), AgentServerClientUnvalidatedError)
  assert.equal(seen.length, 0)
  client.markValidated()
  const result = await client.managementInventory()
  assert.equal(result.time, Date.parse('2027-01-01T01:02:03.342Z'))
  assert.equal(result.hostname, 'synthetic')
  for (const value of [' RELEASe ', 'MOCK', 'Demo', 'pyproject']) assert.equal(filterProjects(result.projects, value, true).length, 1)
  const sample = await client.managementHardware()
  assert.equal(sample.gpus[0].utilization, 81)
  assert.equal(sample.training, 1)
  assert.deepEqual(seen, [
    ['GET', '/api/management/inventory?max_depth=4&max_projects=200', 'test-only', undefined],
    ['GET', '/api/management/hardware', 'test-only', undefined],
  ])
  for (const code of [404, 403, 401]) {
    status = code
    await assert.rejects(client.managementHardware(), (e: unknown) => e instanceof ServerError && e.status === code)
    assert.equal(client.isValidated, code !== 401)
  }
  client.dispose()
})

test('real loopback cancellation stops waiting for a pending server reply', async t => {
  const server = createServer(() => {}).listen(0, '127.0.0.1')
  t.after(() => { server.closeAllConnections(); server.close() })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const client = new AgentServerClient('http://127.0.0.1:' + address.port)
  const controller = new AbortController()
  const received = once(server, 'request')
  const result = client.managementHardware(controller.signal)
  await received
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  client.dispose()
})

test('invalid or writable responses cannot render as empty, idle or clean', () => {
  const bad = [{ read_only: false }, { version: 2 }, { generated_at: 'unknown' }]
  for (const override of bad) {
    assert.throws(() => readInventory({ ...inventory, ...override }))
    assert.throws(() => readHardware({ ...hardware, ...override }))
  }
  assert.throws(() => readInventory({ ...inventory, projects: [null] }))
  assert.throws(() => readInventory({ ...inventory, scan: {} }))
  assert.throws(() => readHardware({ ...hardware, gpus: undefined }))
  assert.equal(readHardware({ ...hardware, gpus: [] }).training, null)
  const dirty = readInventory({ ...inventory, projects: [{ name: 'x', path: '/mock', dirty: 'false' }] })
  assert.equal(dirty.projects[0].dirty, null)
  assert.equal(filterProjects(dirty.projects, '', true).length, 0)
})

const handoff = { relative_path: '03-handoff.md', modified_at: common.generated_at, size_bytes: 48 }
const report = {
  ...common, manager: {
    configured: true, current_phase: 'stage-3', next_action: 'inspect environments',
    files: [handoff, { ...handoff, relative_path: '../03-handoff.md' }, { ...handoff, relative_path: 'logs/private.md' }],
  },
}
const content = { ...common, ...handoff, content: 'new handoff', truncated: false }

test('native handoff reads require validation and will only request known document names', async t => {
  const seen: unknown[] = []
  const server = createServer((request, response) => {
    seen.push([request.method, request.url, request.headers['x-agentsdock-token'], request.headers['x-zenithdock-token']])
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(request.url!.includes('/file?') ? content : report))
  }).listen(0, '127.0.0.1')
  t.after(() => { server.closeAllConnections(); server.close() })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const client = new AgentServerClient('http://127.0.0.1:' + address.port, 'test-only', { requireValidation: true })
  await assert.rejects(client.managementManager(), AgentServerClientUnvalidatedError)
  const known = readManager(report).documents[0]
  await assert.rejects(client.managementHandoff(known), AgentServerClientUnvalidatedError)
  assert.equal(seen.length, 0)
  client.markValidated()
  const status = await client.managementManager()
  assert.equal(status.next, 'inspect environments')
  assert.equal(status.documents.length, 1)
  await assert.rejects(client.managementHandoff({ ...known, path: '../03-handoff.md' } as any), TypeError)
  assert.equal((await client.managementHandoff(status.documents[0])).text, 'new handoff')
  assert.deepEqual(seen, [
    ['GET', '/api/management/manager', 'test-only', undefined],
    ['GET', '/api/management/manager/file?relative_path=03-handoff.md', 'test-only', undefined],
  ])
  client.dispose()
})

test('rejects stale and writable handoffs; caps plaintext previews and hides credential-like lines', () => {
  const doc = readManager(report).documents[0]
  for (const override of [{ read_only: false }, { version: 2 }]) {
    assert.throws(() => readManager({ ...report, ...override }))
    assert.throws(() => readHandoff({ ...content, ...override }, doc))
  }
  for (const override of [{ relative_path: '00-index.md' }, { size_bytes: 2 }, { modified_at: 'different' }, { truncated: null }]) {
    assert.throws(() => readHandoff({ ...content, ...override }, doc))
  }
  const unsafe = ['Authorization: Bearer example', 'password=example', 'API_KEY: example', '令牌：example', 'https://name:example@host', 'a'.repeat(64)]
  const masked = readHandoff({ ...content, content: unsafe.join('\n') }, doc)
  assert.equal(masked.text, unsafe.map(() => '•••').join('\n'))
  assert.equal(readHandoff({ ...content, content: '-----BEGIN PRIVATE KEY-----\nexample' }, doc).text, '•••')
  const long = readHandoff({ ...content, content: '中'.repeat(13000) }, doc)
  assert.equal(long.text.length, 12000)
  assert.equal(long.truncated, true)
  assert.deepEqual(readManager({ ...report, manager: { ...report.manager, configured: false } }).documents, [])
})

test('older servers retain their report when document metadata is absent', () => {
  const partial = readManager({ ...report, manager: { ...report.manager, files: [{ ...handoff, modified_at: null }] } })
  assert.equal(partial.phase, 'stage-3')
  assert.deepEqual(partial.documents, [])
  assert.deepEqual(readManager({ ...report, manager: { ...report.manager, files: undefined } }).documents, [])
})
