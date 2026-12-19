import test from 'node:test'
import assert from 'node:assert/strict'
import { createOfficeClient } from '../src/office/client.ts'
import { fixture, recovery, emptyFixture } from '../contracts/fixtures.ts'
const dam = (make = fixture) => ({ ...make(), source: 'dam' })
const response = (data = dam(), status = 200) => Response.json(data, { status })
const flush = () => new Promise((resolve) => setImmediate(resolve))
function setup() {
  let time = 0,
    id = 0,
    state
  const jobs = new Map(),
    requests = []
  const timers = {
    setTimeout(fn, ms) {
      jobs.set(++id, { fn, at: time + ms })
      return id
    },
    clearTimeout(key) {
      jobs.delete(key)
    },
  }
  function advance(ms) {
    const end = time + ms
    while (jobs.size) {
      const [key, { fn, at }] = [...jobs].sort((a, b) => a[1].at - b[1].at)[0]
      if (at > end) break
      jobs.delete(key)
      time = at
      fn()
    }
    time = end
  }
  const client = createOfficeClient({
    timers,
    now: () => time,
    onChange: (s) => (state = s),
    fetchImpl: (url, options) =>
      new Promise((resolve, reject) =>
        requests.push({ url, ...options, resolve, reject }),
      ),
  })
  return {
    client,
    advance,
    requests,
    get state() {
      return state
    },
    get delay() {
      return state.retryAt - time
    },
    async reply(r = response()) {
      requests.at(-1).resolve(r)
      await flush()
    },
  }
}
test('only polls while visible, every ten seconds from request start with no overlap', async () => {
  const h = setup()
  h.client.start(false)
  h.advance(30000)
  assert.equal(h.requests.length, 0)
  h.client.setVisible(true)
  h.client.setVisible(true)
  assert.equal(h.state.status, 'loading')
  const first = h.requests[0]
  assert.deepEqual(
    [first.url, first.method, first.cache],
    ['/api/v1/office', 'GET', 'no-store'],
  )
  h.advance(6000)
  await h.reply()
  assert.equal(h.state.receipt.receivedAtMs, 36000)
  h.advance(3999)
  assert.equal(h.requests.length, 1)
  h.advance(1)
  assert.equal(h.requests.length, 2)
  h.client.setVisible(false)
  assert.ok(h.requests[1].signal.aborted)
  h.advance(60000)
  h.client.setVisible(true)
  assert.equal(h.requests.length, 3)
  await h.reply(response(dam(emptyFixture)))
  assert.deepEqual(h.state.receipt.snapshot.projects, [])
})
test('stop and session restart discard late responses and late bodies', async () => {
  const h = setup()
  h.client.start()
  const first = h.requests[0]
  h.client.stop()
  assert.ok(first.signal.aborted)
  await h.reply()
  assert.equal(h.state.receipt, null)
  h.client.start()
  const body = Promise.withResolvers()
  await h.reply({ status: 200, json: () => body.promise })
  h.client.start()
  await h.reply(response(dam(emptyFixture)))
  body.resolve(dam())
  await flush()
  assert.deepEqual(h.state.receipt.snapshot.projects, [])
  h.client.stop()
  h.advance(90000)
  assert.equal(h.requests.length, 3)
})
test('timeout aborts and ignores an uncooperative transport', async () => {
  const h = setup()
  h.client.start()
  h.advance(8000)
  assert.ok(h.requests[0].signal.aborted)
  assert.equal(h.state.status, 'disconnected')
  await h.reply()
  assert.equal(h.state.receipt, null)
  h.advance(10000)
  await h.reply()
  assert.equal(h.state.status, 'connected')
})
test('network errors and 503 retain the last receipt, bound backoff and recover', async () => {
  const h = setup()
  h.client.start()
  await h.reply()
  const receipt = h.state.receipt
  h.advance(10000)
  h.requests.at(-1).reject(new Error('network'))
  await flush()
  for (const ms of [10000, 20000, 40000, 60000, 60000]) {
    assert.equal(h.state.status, 'disconnected')
    assert.equal(h.state.receipt, receipt)
    assert.equal(h.delay, ms)
    h.advance(ms)
    if (h.requests.length < 7) await h.reply(response({}, 503))
  }
  await h.reply(response(dam(recovery)))
  assert.deepEqual(h.state.receipt.snapshot, dam(recovery))
  h.advance(10000)
  await h.reply(response({}, 503))
  assert.equal(h.delay, 10000)
})
for (const status of [401, 403])
  test(status + ' clears the receipt and stops until restart', async () => {
    const h = setup()
    h.client.start()
    await h.reply()
    h.advance(10000)
    await h.reply(response({}, status))
    assert.deepEqual(h.state, { status: 'denied', receipt: null })
    h.client.setVisible(false)
    h.client.setVisible(true)
    h.advance(90000)
    assert.equal(h.requests.length, 2)
    h.client.start()
    assert.equal(h.state.receipt, null)
  })
test('never accepts fixtures, malformed JSON or malformed DAM records', async () => {
  const h = setup()
  h.client.start()
  for (const r of [
    response(fixture()),
    new Response('{'),
    response({ ...dam(), projects: [{}] }),
  ]) {
    await h.reply(r)
    assert.equal(h.state.status, 'invalid')
    assert.equal(h.state.receipt, null)
    h.advance(h.delay)
  }
})
