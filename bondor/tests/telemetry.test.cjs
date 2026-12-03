const assert = require('node:assert/strict')
const { test } = require('node:test')
const { fresh, message } = require('./register.cjs')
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
