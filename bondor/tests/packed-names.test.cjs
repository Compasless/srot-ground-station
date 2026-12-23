// The frames below were made by the firmware's own src/comms/packed_names.h.
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { Writable } = require('node:stream')
const { root, fresh } = require('./register.cjs')
const { send, MavLinkProtocolV2 } = require('node-mavlink')
const { minimal, common } = require('mavlink-mappings')
const { MavlinkConnection } = fresh('main/mavlink/connection.ts')
const { PackedNames } = fresh('main/mavlink/packedNames.ts')
const udp = require(root + '/main/mavlink/udpLink.ts')

const NAMES = 42754, VALUES = 42753
const boot1 = { names: '3412004b494c4c5f4641554c54004c45414b00', values: '341209000000000000803f010000003f' }
const boot2 = { names: '7856004c45414b004b494c4c5f4641554c5400', values: '785609000000000000003f010000803f' }
const truth = [{ timeBootMs: 9, name: 'KILL_FAULT', value: 1 }, { timeBootMs: 9, name: 'LEAK', value: 0.5 }]
const pad = hex => [...Buffer.from(hex, 'hex'), ...Array(128).fill(0)].slice(0, 128)

test('values come back under the names the board told', () => {
  const packed = new PackedNames(() => assert.fail('nothing was unknown'))
  const read = (type, hex) => packed.read(type, pad(hex), hex.length / 2, 0)
  assert.deepEqual(read(NAMES, boot1.names), [])
  assert.deepEqual(read(VALUES, boot1.values), truth)
  assert.deepEqual(packed.read(1, pad(boot1.values), 16, 0), [])
})

test('a rebooted board is never read with the names of the boot before', () => {
  let asked = 0
  const packed = new PackedNames(() => asked++)
  const read = (type, hex, now) => packed.read(type, pad(hex), hex.length / 2, now)
  read(NAMES, boot1.names, 0)
  assert.deepEqual(read(VALUES, boot2.values, 10), [])
  assert.deepEqual(read(VALUES, boot2.values, 20), [])
  assert.equal(asked, 1)
  read(VALUES, boot2.values, 1010)
  assert.equal(asked, 2)
  read(NAMES, boot2.names, 1020)
  assert.deepEqual(read(VALUES, boot2.values, 1030), [truth[1], truth[0]])
})

test('the connection hands them on as named values and asks when a name is missing', async t => {
  const bytes = async message => {
    const chunks = []
    await send(new Writable({ write: (c, _e, done) => { chunks.push(Buffer.from(c)); done() } }),
      message, new MavLinkProtocolV2(1, 1))
    return Buffer.concat(chunks)
  }
  const tunnel = (type, hex) => Object.assign(new common.Tunnel(),
    { targetSystem: 0, targetComponent: 0, payloadType: type, payloadLength: hex.length / 2, payload: pad(hex) })
  const Original = udp.UdpLink
  let link
  udp.UdpLink = class {
    constructor(_opts, callbacks) { this.cb = callbacks; this.writes = []; link = this }
    write(buf) { this.writes.push(Buffer.from(buf)) }
    close() {}
  }
  const messages = []
  const connection = new MavlinkConnection(m => messages.push(m), () => {})
  t.after(() => { connection.disconnect(); udp.UdpLink = Original })
  connection.connect({ kind: 'udp' })
  link.cb.onStatus({ connected: true })
  const feed = async message => { link.cb.onData(await bytes(message)); await new Promise(r => setImmediate(r)) }
  await feed(new minimal.Heartbeat())
  link.writes.length = 0

  await feed(tunnel(VALUES, boot1.values))
  assert.equal(messages.filter(m => m.name === 'NAMED_VALUE_FLOAT').length, 0)
  const asks = link.writes.filter(b => b[7] === 76)            // COMMAND_LONG
  assert.equal(asks.length, 1)
  assert.equal(asks[0].readFloatLE(10), 385)
  assert.equal(asks[0].readFloatLE(14), 1e6)

  await feed(tunnel(NAMES, boot1.names))
  await feed(tunnel(VALUES, boot1.values))
  const values = messages.filter(m => m.name === 'NAMED_VALUE_FLOAT')
  assert.deepEqual(values.map(m => m.fields), truth)
  assert.equal(values[0].sourceSystem, 1)
  assert.equal(messages.some(m => m.name === 'TUNNEL'), false)
})
