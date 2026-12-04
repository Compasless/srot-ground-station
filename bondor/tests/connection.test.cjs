const assert = require('node:assert/strict')
const { test } = require('node:test')
const { Writable } = require('node:stream')
const { root, fresh } = require('./register.cjs')
const { send, MavLinkProtocolV2 } = require('node-mavlink')
const { minimal, common, ardupilotmega } = require('mavlink-mappings')
const { MavlinkConnection } = fresh('main/mavlink/connection.ts')
const udp = require(root + '/main/mavlink/udpLink.ts')

async function bytes(message, sysid = 1, compid = 1) {
  const chunks = []
  const stream = new Writable({ write: (chunk, _enc, done) => { chunks.push(Buffer.from(chunk)); done() } })
  await send(stream, message, new MavLinkProtocolV2(sysid, compid))
  return Buffer.concat(chunks)
}
function fixture(t) {
  const links = [], messages = [], statuses = []
  const Original = udp.UdpLink
  udp.UdpLink = class {
    constructor(opts, callbacks) { this.cb = callbacks; this.writes = []; links.push(this) }
    write(buf) { this.writes.push(Buffer.from(buf)) }
    close() { this.closed = true }
  }
  const connection = new MavlinkConnection(m => messages.push(m), s => statuses.push(s))
  t.after(() => { connection.disconnect(); udp.UdpLink = Original })
  connection.connect({ kind: 'udp' })
  links[0].cb.onStatus({ connected: true })
  return { connection, links, messages, statuses }
}

test('retired link data and close/error cannot change its successor or stop its heartbeat', async t => {
  const { connection, links, messages } = fixture(t)
  connection.connect({ kind: 'udp' })
  links[1].cb.onStatus({ connected: true })
  const heartbeat = connection.hbTimer
  links[0].cb.onStatus({ connected: false, error: 'late retired close' })
  assert.equal(connection.getStatus().connected, true)
  assert.equal(connection.hbTimer, heartbeat)
  const hb = new minimal.Heartbeat(); hb.baseMode = 128; hb.customMode = 23
  links[0].cb.onData(await bytes(hb))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(messages.length, 0)
})

test('mixed router sources cannot overwrite the vehicle heartbeat', async t => {
  const { links, messages } = fixture(t)
  const vehicle = new minimal.Heartbeat(); vehicle.baseMode = 128; vehicle.customMode = 23
  const companion = new minimal.Heartbeat(); companion.baseMode = 0; companion.customMode = 0
  links[0].cb.onData(await bytes(vehicle))
  links[0].cb.onData(await bytes(companion, 255, 191))
  links[0].cb.onData(await bytes(companion, 2, 1))
  links[0].cb.onData(await bytes(companion, 1, 42))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(messages.length, 1)
  assert.equal(messages[0].fields.baseMode, 128)
  assert.equal(messages[0].fields.customMode, 23)
  assert.equal(messages[0].sourceSystem, 1)
  assert.equal(messages[0].sourceComponent, 1)
})

test('vehicle ACKs addressed to the companion are not Bondor command feedback', async t => {
  const { links, messages } = fixture(t)
  for (const [sysid, compid] of [[255,191], [253,190], [255,190], [0,0]]) {
    const ack = new common.CommandAck()
    ack.command = 31000; ack.result = 4; ack.resultParam2 = 1
    ack.targetSystem = sysid; ack.targetComponent = compid
    links[0].cb.onData(await bytes(ack))
  }
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(messages.length, 2)
  assert.deepEqual(messages.map(m => m.fields.targetComponent), [190, 0])
  assert.deepEqual(messages.map(m => m.fields.resultParam2), [1, 1])
})

test('ESC_STATUS remains decodable with the registry-derived CRC table', async t => {
  const { links, messages } = fixture(t)
  const EscStatus = Object.values({ ...common.REGISTRY, ...ardupilotmega.REGISTRY }).find(c => c.MSG_ID === 291)
  assert.ok(EscStatus)
  const rpm = new EscStatus()
  rpm.index = 4; rpm.timeUsec = 123456n; rpm.rpm = [12, -34, 56, 78]
  rpm.voltage = [0,0,0,0]; rpm.current = [0,0,0,0]
  links[0].cb.onData(await bytes(rpm))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(messages.length, 1)
  assert.equal(messages[0].name, 'ESC_STATUS')
  assert.deepEqual(messages[0].fields.rpm, [12,-34,56,78])
})

module.exports = { bytes }

test('a delayed import/save IPC request cannot write to a successor connection', t => {
  const {connection,links}=fixture(t)
  const session=connection.getStatus().session ?? 1
  connection.connect({kind:'udp'})
  links[1].cb.onStatus({connected:true})
  const before=links[1].writes.length
  connection.sendParamSet({id:'FS_GCS_COMPID',value:0,session})
  connection.sendCommandLong({command:245,params:[1],session})
  assert.equal(links[1].writes.length,before)
  const current=connection.getStatus().session
  connection.sendParamSet({id:'GAIN',value:0.5,session:current})
  assert.equal(links[1].writes.length,before+1)
})
