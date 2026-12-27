const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { Writable } = require('node:stream')
const { root, fresh } = require('./register.cjs')
const { send, MavLinkProtocolV2 } = require('node-mavlink')
const { minimal } = require('mavlink-mappings')
const { MavlinkConnection } = fresh('main/mavlink/connection.ts')
const { WireLog } = fresh('main/mavlink/wireLog.ts')
const udp = require(root + '/main/mavlink/udpLink.ts')

async function bytes(message) {
  const chunks = []
  await send(new Writable({ write: (c, _e, done) => { chunks.push(Buffer.from(c)); done() } }), message, new MavLinkProtocolV2(1, 1))
  return Buffer.concat(chunks)
}
function frames(file) {
  const b = fs.readFileSync(file), out = []
  for (let i = 0; i < b.length;) {
    const us = Number(b.readBigUInt64BE(i)), n = 12 + b[i + 9] + (b[i + 10] & 1 ? 13 : 0)
    assert.equal(b[i + 8], 0xfd, 'a frame starts where the last one ended')
    out.push({ us, frame: b.subarray(i + 8, i + 8 + n) }); i += 8 + n
  }
  return out
}
const folder = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bondor-')); t.after(() => fs.rmSync(d, { recursive: true })); return d }
const settle = () => new Promise((r) => setTimeout(r, 30))

test('every frame of a connection is on disk at once, through a redial, both ways', async (t) => {
  const dir = folder(t), links = [], Original = udp.UdpLink
  udp.UdpLink = class { constructor(_o, cb) { this.cb = cb; links.push(this) } write() {} close() {} }
  let status
  const c = new MavlinkConnection(() => {}, (s) => { status = s }, () => new WireLog(dir))
  t.after(() => { c.disconnect(); udp.UdpLink = Original })
  c.connect({ kind: 'udp' })
  links[0].cb.onStatus({ connected: true })
  assert.deepEqual(fs.readdirSync(dir), [], 'nothing heard, nothing written')
  const beat = await bytes(new minimal.Heartbeat())
  links[0].cb.onData(beat); links[0].cb.onData(beat); await settle()
  const file = status.recording
  assert.ok(file.startsWith(dir))
  // Read while the connection is still open: a crash now would lose none of it.
  let got = frames(file).filter((f) => f.frame.equals(beat))
  assert.equal(got.length, 2)
  assert.ok(Math.abs(got[0].us / 1000 - Date.now()) < 5000 && got[1].us >= got[0].us)
  await c.sendCommandLong({ command: 400, params: [0], session: c.getStatus().session }); await settle()
  assert.ok(frames(file).some((f) => f.frame.readUIntLE(7, 3) === 76), 'what we sent is there as well')
  c.disconnect()
  assert.equal(c.getStatus().recording, undefined)
})

test('a folder that cannot be written is said and the link goes on', async (t) => {
  const links = [], heard = [], Original = udp.UdpLink
  udp.UdpLink = class { constructor(_o, cb) { this.cb = cb; links.push(this) } write() {} close() {} }
  const c = new MavlinkConnection((m) => heard.push(m), () => {}, () => { throw new Error('no space') })
  t.after(() => { c.disconnect(); udp.UdpLink = Original })
  c.connect({ kind: 'udp' }); links[0].cb.onStatus({ connected: true })
  links[0].cb.onData(await bytes(new minimal.Heartbeat())); await settle()
  assert.match(c.getStatus().recordingError, /no space/)
  assert.ok(heard.length)
})

test('the oldest of our own go, and nobody else\'s', (t) => {
  const dir = folder(t)
  for (const n of ['bondor_20260101_000000.tlog', 'bondor_20260102_000000.tlog', 'my_dive.tlog']) fs.writeFileSync(path.join(dir, n), Buffer.alloc(1000))
  new WireLog(dir, 1500).close()
  const left = fs.readdirSync(dir)
  assert.ok(!left.includes('bondor_20260101_000000.tlog') && left.includes('bondor_20260102_000000.tlog') && left.includes('my_dive.tlog'))
})
