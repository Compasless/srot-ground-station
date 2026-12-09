const assert = require('node:assert/strict')
const { test } = require('node:test')
const { fresh, message } = require('./register.cjs')
test('RPM integral metadata displays the per-cycle tuning result without rounding it away', () => {
  const { getParamMeta } = fresh('renderer/src/metadata/srotParams.ts')
  const meta = getParamMeta('RPM_KI')
  assert.equal((0.0005).toFixed(meta.decimals), '0.000500')
  assert.equal(meta.step, 0.000001)
})
function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10000 })
  const sends = []
  global.window = { bondor: {
    sendCommandLong: async command => { sends.push(command) },
    sendParamSet: async row => { sends.push(row) }, requestParamList: async () => {},
    requestParamReadIndex: async () => {}, onMessage: () => {}, onStatus: () => {},
    getStatus: async () => ({ connected: true, kind: 'udp', session: 1 })
  } }
  const module = fresh('renderer/src/store/telemetry.ts')
  const store = module.useTelemetry
  store.getState().setStatus({ connected: true, kind: 'udp', session: 1 })
  t.after(() => { store.getState().stopRecording(); t.mock.timers.reset(); delete global.window })
  return { module, store, sends }
}
async function advance(t, count = 120, step = 1000) {
  for (let n = 0; n < count; n++) { t.mock.timers.tick(step); await Promise.resolve() }
}

test('measured moves require fresh board capability, live depth hold and valid units', t => {
  const { store, sends } = fixture(t)
  const dist = () => store.getState().sendMove(10, -0.3, 0.2, 1, 10)
  store.getState().ingest(message('HEARTBEAT', { baseMode: 128, customMode: 2 }))
  const baseline = sends.length
  dist()
  assert.equal(sends.length, baseline)
  store.getState().ingest(message('NAMED_VALUE_FLOAT', { name: 'DIST_CAP', value: 1 }))
  dist()
  assert.deepEqual(sends.at(-1).params, [10, -0.3, 0.2, 1, 10])
  const sent = sends.length
  store.getState().sendMove(10, 0.3, 2.0, 1, 10)
  t.mock.timers.tick(2100)
  dist()
  assert.equal(sends.length, sent)
})

test('movement request tokens require a fresh capability and stay bound to the connection', t => {
  const { store, sends } = fixture(t)
  const move = () => store.getState().sendMove(0, 3, 0.2, 0, 10)
  store.getState().ingest(message('NAMED_VALUE_FLOAT', { name: 'MOVE_CAP', value: 1 }))
  move()
  move()
  const [a, b] = sends.map(send => send.params[5])
  assert.ok(Number.isInteger(a) && a >= 1 && a <= 0x7fffff)
  assert.equal(b, a % 0x7fffff + 1)
  assert.equal(sends.at(-1).session, 1)
  t.mock.timers.tick(3000)
  move()
  assert.equal(sends.at(-1).params.length, 5)
  store.getState().setStatus({ connected: true, kind: 'udp', session: 2 })
  move()
  assert.equal(sends.at(-1).params.length, 5)
  assert.equal(sends.at(-1).session, 2)
})

test('reconnect clears cached parameters and cancels a pending coalesced flush', async t => {
  const { store } = fixture(t)
  store.getState().ingest(message('PARAM_VALUE', { paramId: 'MOT_1_DIRECTION', paramValue: -1, paramCount: 1, paramIndex: 0 }))
  store.getState().setStatus({ connected: false, session: 2 })
  store.getState().setStatus({ connected: true, kind: 'udp', session: 2 })
  await advance(t, 1, 80)
  assert.deepEqual(store.getState().paramValues, {})
  assert.equal(store.getState().paramCount, 0)
  store.getState().ingest(message('PARAM_VALUE', { paramId: 'MOT_1_DIRECTION', paramValue: -1, paramCount: 1, paramIndex: 0 }))
  await advance(t, 1, 80)
  assert.deepEqual(store.getState().paramValues, {})
})

test('an import stops on reconnect and never writes the remaining batch to the replacement board', async t => {
  const { store, sends } = fixture(t)
  const rows = Array.from({length: 16}, (_, i) => ({name: `PARAM_${i}`, value: i}))
  window.bondor.sendParamSet = async row => {
    sends.push({ ...row, session: store.getState().status.session })
    store.getState().ingest(message('PARAM_VALUE', { paramId: row.id, paramValue: row.value }, store.getState().status.session))
  }
  const resultPromise = store.getState().writeParams(rows)
  store.getState().setStatus({ connected: false, session: 2 })
  store.getState().setStatus({ connected: true, kind: 'udp', session: 2 })
  await advance(t)
  const result = await resultPromise
  assert.equal(result.cancelled, true)
  assert.equal(sends.some(row => row.session === 2), false)
  assert.deepEqual(store.getState().paramValues, {})
})

test('a save on the retired connection cannot confirm a new board or survive a reconnect', async t => {
  const { store } = fixture(t)
  const pending = store.getState().saveParams()
  store.getState().setStatus({ connected: false, session: 2 })
  store.getState().setStatus({ connected: true, kind: 'udp', session: 2 })
  store.getState().ingest(message('COMMAND_ACK', {command:245,result:0}, 2))
  store.getState().ingest(message('STATUSTEXT', {severity:6,text:'Params saved to flash'}, 2))
  await advance(t)
  assert.equal((await pending).state, 'cancelled')
})

test('save evidence still sees failure after both retained buffers reach capacity', async t => {
  const { store } = fixture(t)
  for (let i=0; i<220; i++) store.getState().ingest(message('STATUSTEXT', {severity:6,text:'old'}))
  for (let i=0; i<60; i++) store.getState().ingest(message('COMMAND_ACK', {command:176,result:0}))
  const pending = store.getState().saveParams()
  store.getState().ingest(message('COMMAND_ACK', {command:245,result:0}))
  store.getState().ingest(message('STATUSTEXT', {severity:3,text:'SAVE FAILED - params NOT written'}))
  await advance(t)
  assert.equal((await pending).state, 'failed')
})

test('an armed save reports queued until disarm without claiming persistence', async t => {
  const { store } = fixture(t)
  const pending = store.getState().saveParams()
  store.getState().ingest(message('COMMAND_ACK', {command:245,result:0}))
  store.getState().ingest(message('STATUSTEXT', {severity:6,text:'Params save queued until disarmed'}))
  await advance(t, 1, 60)
  assert.equal((await pending).state, 'queued')
})

test('a completed save takes precedence over its earlier queue notice', async t => {
  const { store } = fixture(t)
  const pending = store.getState().saveParams()
  store.getState().ingest(message('COMMAND_ACK', {command:245,result:0}))
  store.getState().ingest(message('STATUSTEXT', {severity:6,text:'Params save queued until disarmed'}))
  store.getState().ingest(message('STATUSTEXT', {severity:6,text:'Params saved to flash'}))
  await advance(t, 1, 60)
  assert.equal((await pending).state, 'saved')
})

test('blackbox continues recording status after the display history reaches its cap', async t => {
  const { store } = fixture(t)
  for (let i=0; i<220; i++) store.getState().ingest(message('STATUSTEXT', {severity:6,text:'old'}))
  store.getState().startRecording()
  store.getState().ingest(message('STATUSTEXT', {severity:3,text:'new failure'}))
  await advance(t, 1, 50)
  store.getState().stopRecording()
  assert.match(store.getState().recordingEventsCsv() || '', /new failure/)
})

test('renderer reload snapshots the existing connection without overwriting a newer event', async t => {
  const { module, store } = fixture(t)
  store.setState({ status: { connected: false } })
  let statusCb, resolveSnapshot
  window.bondor.onStatus = cb => { statusCb = cb }
  window.bondor.getStatus = () => new Promise(resolve => { resolveSnapshot = resolve })
  module.wireTelemetry()
  assert.equal(typeof resolveSnapshot, 'function')
  statusCb({connected:true,kind:'udp',session:2})
  resolveSnapshot({connected:true,kind:'udp',session:1})
  await Promise.resolve()
  assert.equal(store.getState().status.session, 2)
})

test('healthy float32 parameter echo completes normally on one session', async t => {
  const { store, sends } = fixture(t)
  window.bondor.sendParamSet = async row => {
    sends.push(row)
    store.getState().ingest(message('PARAM_VALUE', {paramId:row.id,paramValue:Math.fround(row.value)}))
  }
  const pending = store.getState().writeParams([{name:'GAIN',value:0.123456789}])
  await advance(t)
  const result = await pending
  assert.deepEqual(result.failed, [])
  assert.deepEqual(result.written, ['GAIN'])
  assert.equal(result.cancelled, undefined)
  assert.equal(sends.length, 1)
})

test('LoRa diagnostics and cached heartbeats cannot extend vehicle freshness', t => {
  const { store, module } = fixture(t)
  const ingest = (name, value) => store.getState().ingest(message('NAMED_VALUE_FLOAT', { name, value }))
  ingest('LORA_HZ', 8)
  assert.equal(module.isLoRa(store.getState()), true)
  assert.equal(module.loRaFresh(store.getState()), false)
  ingest('LORA_VALID', 48)
  ingest('WTEMP', 22)
  assert.equal(module.loRaFresh(store.getState()), true)
  t.mock.timers.tick(750)
  ingest('LORA_RX', 10)
  store.getState().ingest(message('HEARTBEAT', { baseMode: 128, customMode: 19 }))
  assert.equal(module.loRaFresh(store.getState()), false)
  ingest('LORA_VALID', 32)
  assert.equal(module.loRaFresh(store.getState()), true)
  assert.equal(store.getState().named.WTEMP, undefined)
  store.getState().setStatus({ connected: true, kind: 'serial', session: 2 })
  assert.equal(module.isLoRa(store.getState()), false)
  assert.equal(module.loRaFresh(store.getState()), false)
})


test('keeps the last measurements during radio gaps and disconnects while live state expires', t => {
  const { store, module } = fixture(t)
  const ingest = (name, fields) => store.getState().ingest(message(name, fields))
  const named = (name, value) => ingest('NAMED_VALUE_FLOAT', { name, value })
  named('LORA_VALID', 48)
  named('LORA_HZ', 8)
  named('LORA_DLQ', 100)
  ingest('ATTITUDE', { roll: 0.1, pitch: -0.2, yaw: 1.2 })
  ingest('VFR_HUD', { alt: -1.4 })
  named('WTEMP', 23)
  ingest('STATUSTEXT', { severity: 3, text: 'Output authority lost' })
  assert.equal(module.loRaFresh(store.getState()), true)
  t.mock.timers.tick(800)
  named('LORA_HZ', 0)
  named('LORA_DLQ', 0)
  assert.equal(module.loRaFresh(store.getState()), false)
  const link = () => module.loRaLinkStatus(store.getState().status.connected, store.getState().loraLastFrameTs, Date.now())
  assert.equal(link(), 'receiving')
  t.mock.timers.tick(700)
  assert.equal(link(), 'delayed')
  t.mock.timers.tick(1500)
  assert.equal(link(), 'stale')
  assert.equal(store.getState().lastKnown.radio.LORA_HZ, 8)
  assert.equal(store.getState().lastKnown.radio.LORA_DLQ, 100)
  store.getState().setStatus({ connected: false, session: 2 })
  assert.equal(link(), 'offline')
  assert.equal(store.getState().loraLastFrameTs, 0)
  assert.equal(store.getState().lastKnown.depth.value, 1.4)
  assert.equal(store.getState().lastKnown.attitude.yaw, 1.2)
  assert.equal(store.getState().lastKnown.water.value, 23)
  assert.equal(store.getState().statusText.at(-1).text, 'Output authority lost')
  t.mock.timers.tick(20)
  store.getState().setStatus({ connected: true, kind: 'serial', session: 3 })
  assert.equal(link(), 'waiting')
  assert.ok(store.getState().lastKnown.attitude.ts < store.getState().sessionStartedAt)
  store.getState().ingest(message('ATTITUDE', { roll: 0, pitch: 0, yaw: 0.6 }, 3))
  store.getState().ingest(message('NAMED_VALUE_FLOAT', { name: 'LORA_VALID', value: 32 }, 3))
  assert.equal(link(), 'receiving')
  assert.equal(store.getState().lastKnown.attitude.yaw, 0.6)
  assert.equal(store.getState().lastKnown.water.value, 23)
  assert.equal(store.getState().named.WTEMP, undefined)
})

test('legacy bridge packet counters report freshness without a version-2 marker', t => {
  const { store, module } = fixture(t)
  store.getState().ingest(message('NAMED_VALUE_FLOAT', { name: 'LORA_RX', value: 10 }))
  assert.equal(module.loRaFresh(store.getState()), true)
  t.mock.timers.tick(800)
  store.getState().ingest(message('NAMED_VALUE_FLOAT', { name: 'LORA_RX', value: 10 }))
  assert.equal(module.loRaFresh(store.getState()), false)
  store.getState().ingest(message('NAMED_VALUE_FLOAT', { name: 'LORA_RX', value: 11 }))
  assert.equal(module.loRaFresh(store.getState()), true)
})


test('LoRa parameter gap recovery pauses on loss and paces and rotates reads', async t => {
  const { store, module } = fixture(t)
  const reads = []
  window.bondor.requestParamReadIndex = async index => reads.push(index)
  window.bondor.getStatus = async () => store.getState().status
  store.getState().setStatus({ connected: true, kind: 'serial', session: 1 })
  module.wireTelemetry()
  await Promise.resolve()
  store.getState().ingest(message('PARAM_VALUE', { paramId: 'FIRST', paramValue: 1, paramCount: 20, paramIndex: 0 }))
  const freshFrame = () => store.getState().ingest(message('NAMED_VALUE_FLOAT', { name: 'LORA_VALID', value: 48 }))
  freshFrame()
  t.mock.timers.tick(1800)
  assert.deepEqual(reads, [])
  freshFrame()
  t.mock.timers.tick(400)
  freshFrame()
  t.mock.timers.tick(500)
  assert.deepEqual(reads, [1])
  for (let n = 0; n < 2; n++) {
    t.mock.timers.tick(400)
    freshFrame()
    t.mock.timers.tick(500)
  }
  assert.deepEqual(reads, [1])
  t.mock.timers.tick(400)
  freshFrame()
  t.mock.timers.tick(500)
  assert.deepEqual(reads, [1, 2])
})


test('live named measurements expire while heartbeat remains live, preserving last-known evidence', async t => {
  const { store, module } = fixture(t)
  module.wireTelemetry()
  await Promise.resolve()
  const ingest = (name, value) => store.getState().ingest(message('NAMED_VALUE_FLOAT', { name, value }))
  ingest('LEAK', 0)
  ingest('WTEMP', 24)
  ingest('DEPTH_OUT', .2)
  for (let n = 0; n < 4; ++n) {
    t.mock.timers.tick(1000)
    store.getState().ingest(message('HEARTBEAT', { baseMode: 0, customMode: 19 }))
  }
  assert.equal(store.getState().named.LEAK, undefined)
  assert.equal(store.getState().named.WTEMP, undefined)
  assert.equal(store.getState().named.DEPTH_OUT, undefined)
  assert.equal(store.getState().lastKnown.leak.value, false)
  assert.equal(store.getState().lastKnown.water.value, 24)
  ingest('WTEMP', 25)
  t.mock.timers.tick(2500)
  assert.equal(store.getState().named.WTEMP, 25)
  ingest('WTEMP', -128)
  assert.equal(store.getState().named.WTEMP, undefined)
  assert.equal(store.getState().lastKnown.water.value, 25)
})

test('LoRa temperature validity follows its own flag and expiry preserves radio classification', async t => {
  const { store, module } = fixture(t)
  module.wireTelemetry()
  await Promise.resolve()
  const named = (name, value) => store.getState().ingest(message('NAMED_VALUE_FLOAT', { name, value }))
  named('LORA_VALID', 32 | 128)
  named('WTEMP', 23)
  named('LORA_VALID', 32 | 128)
  assert.equal(store.getState().named.WTEMP, 23)
  named('LORA_VALID', 32 | 16)
  assert.equal(store.getState().named.WTEMP, undefined)
  assert.equal(store.getState().lastKnown.water.value, 23)
  t.mock.timers.tick(4000)
  assert.equal(module.isLoRa(store.getState()), true)
  assert.equal(module.loRaFresh(store.getState()), false)
  store.getState().setStatus({ connected: true, kind: 'serial', session: 2 })
  store.getState().ingest(message('NAMED_VALUE_FLOAT', { name: 'WTEMP', value: 26 }, 2))
  t.mock.timers.tick(500)
  assert.equal(store.getState().named.WTEMP, 26)
})
