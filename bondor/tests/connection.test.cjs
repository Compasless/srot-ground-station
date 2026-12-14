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

test('trace sequence is assigned before IPC and ignores duplicate board ticks and other sources', async t => {
  const {links,messages}=fixture(t)
  for(const [us, sys] of [[100000,1],[150000,2],[100000,1],[450000,1],[500000,1]]) {
    const f = new common.DebugFloatArray()
    f.timeUsec=BigInt(us); f.arrayId=21315; f.name='CTRL_TRACE'
    f.data=Array(58).fill(0); f.data[12]=127; f.data[13]=2
    links[0].cb.onData(await bytes(f,sys))
  }
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(messages.map(m=>[m.mainTraceSeq,m.mainTraceDeltaUs]),
    [[1,undefined],[1,undefined],[2,350000],[3,50000]])
})

test('252 seconds of MAVLink replay: stalled display vs gaps before and after decode', async t => {
  const {links,messages,connection}=fixture(t)
  const store=fresh('renderer/src/store/telemetry.ts').useTelemetry
  store.getState().setStatus(connection.getStatus())
  const api=store.getState()
  const wire=new MavLinkProtocolV2(1,1)
  const sample=new common.DebugFloatArray()
  sample.arrayId=21315; sample.name='CTRL_TRACE'
  sample.data=Array(58).fill(0); sample.data[12]=127; sample.data[13]=2
  for(let pass=0;pass<2;++pass) {
    messages.length=0
    api.startRecording()
    // 5040 ticks at 20 Hz. Deliver everything in one renderer turn
    // after main has parsed the tail. No UI or recorder timer required.
    for(let i=1;i<=5040;i++) {
      if(pass && i%90>=10 && i%90<16 && i<52*90) continue
      sample.timeUsec=BigInt(i*50000)
      links[0].cb.onData(wire.serialize(sample,i%256))
    }
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(messages.length,5040-pass*52*6)
    for(const m of messages) {
      const tick=Number(m.fields.timeUsec)/50000
      if(pass && tick>=4900 && tick<4906) continue
      api.ingest(m)
    }
    api.stopRecording()
    const [keys,...data]=api.recordingCsv().split('\n').map(r=>r.split(','))
    const rows=data.filter(r=>r[keys.indexOf('boardUs')])
    assert.equal(rows.length,5040-pass*53*6)
    const gaps=rows.filter(r=>Number(r[keys.indexOf('traceGapUs')])>100000)
    assert.equal(gaps.length,pass*53)
    assert.equal(gaps.filter(r=>r[keys.indexOf('mainTraceDeltaUs')]==='350000').length,pass*52)
    assert.equal(gaps.filter(r=>r[keys.indexOf('traceMissingAfterDecode')]==='6').length,pass)
  }
})

test('MAVLink decoder and name handling preserve seven ESC_TEMP values in 48 ESC names', async t => {
  const {links,messages,connection}=fixture(t)
  const {useTelemetry:store}=fresh('renderer/src/store/telemetry.ts')
  const {escTemperature}=fresh('renderer/src/store/escReadings.ts')
  store.getState().setStatus(connection.getStatus())
  const wire=new MavLinkProtocolV2(1,1)
  const names=new Map([['ESC_PRES',127],['ESC_WARN',0]])
  for(let i=1;i<=8;i++) {
    for(const kind of ['ERPM','EDT','CRC','NONE']) names.set('ESC_'+kind+i,0)
  }
  for(let i=1;i<=7;i++) {
    names.set('ESC_TEMP'+i,24+i)
    names.set('ESC_STAT'+i,0)
  }
  const packets=[]
  for(const [name,value] of names) {
    const m=Object.assign(new common.NamedValueFloat(),{name,value,timeBootMs:1685085})
    packets.push(wire.serialize(m,packets.length))
  }
  links[0].cb.onData(Buffer.concat(packets))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(messages.length,48)
  assert.deepEqual(messages.map(m=>m.fields.name),[...names.keys()])
  for(const m of messages) store.getState().ingest(m)
  const live=store.getState().named
  for(let i=0;i<7;i++) assert.equal(escTemperature(live,i),(25+i)+' \u00b0C')
  assert.equal(live.ESC_TEMP8,undefined)
})
