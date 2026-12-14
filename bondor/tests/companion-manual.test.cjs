const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { root, fresh } = require('./register.cjs')

function diveView(state) {
  const module = { exports: {} }
  const source = fs.readFileSync(root + '/renderer/src/views/DiveView.tsx', 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX
  } }).outputText
  const element = ({ children, label, sx, disabled }) => React.createElement('div', {
    'data-disabled': disabled ? 'yes' : undefined,
    'data-warning': sx?.color === 'error.main' ? 'true' : undefined
  }, children, label)
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    if (name === '@mui/material') return new Proxy({}, { get: () => element })
    if (name === '../store/escReadings') return fresh('renderer/src/store/escReadings.ts')
    if (name === '../store/telemetry') return {
      rpmWarning: require(root + '/renderer/src/store/telemetry.ts').rpmWarning,
      armBlockReason: require(root + '/renderer/src/store/telemetry.ts').armBlockReason,
      temperatureHint: require(root + '/renderer/src/store/telemetry.ts').temperatureHint,
      useTelemetry: select => select(state), useThrottledTelemetry: () => state,
      useLinkClock: () => 10000, isLoRa: () => false
    }
    if (name === '../joystick/useGamepad') return { useGamepad: () => ({ last: {} }) }
    if (name.startsWith('../components/')) return { default: element }
    if (name === '../../../shared/protocol') return fresh('shared/protocol.ts')
    if (name === '../metadata/thrusterFrames') return fresh('renderer/src/metadata/thrusterFrames.ts')
    return require(name)
  } })
  return () => renderToStaticMarkup(React.createElement(module.exports.default))
}

test('manual-capable firmware removes the saved-wildcard workaround while older firmware keeps its warning', () => {
  const state = {
    status: { connected: true }, paramValues: { FS_GCS_SYSID: 255, FS_GCS_COMPID: 191, FS_GCS_ENABLE: 1 },
    named: { COMP_SEEN: 1 }, lastHeartbeatTs: 10000, sessionStartedAt: 1,
    lastKnown: {}, rpm: [], mode: 19, fwBehaviourRev: 18
  }
  const render = diveView(state)
  assert.match(render(), /Enable bench mode/)
  state.fwBehaviourRev = -1
  assert.match(render(), /Enable bench mode/)
  state.fwBehaviourRev = 19
  assert.doesNotMatch(render(), /Enable bench mode|Companion seen since startup/)
  state.paramValues.FS_GCS_COMPID = 0
  assert.match(render(), /Restore flight config/)
})

test('Dive shows a board pressure fault and suppresses stale telemetry', () => {
  const state = {
    status: { connected: true }, paramValues: {},
    named: { BARO_P2P: 17.1, BARO_HEALT: 0 }, lastHeartbeatTs: 10000, sessionStartedAt: 1,
    lastKnown: {}, rpm: [], mode: 19, fwBehaviourRev: 20
  }
  const render = diveView(state)
  assert.match(render(), /17\.1/)
  assert.doesNotMatch(render(), /data-warning="true"|Jitter|Initialization failed/)
  state.named.BARO_P2P = 0
  state.named.BARO_HEALT = 3
  assert.match(render(), /Initialization failed/)
  assert.match(render(), /data-warning="true"/)
  state.named.BARO_INIT = 5
  assert.match(render(), /Calibration PROM invalid/)
  assert.doesNotMatch(render(), /Initialization failed/)
  state.named.BARO_INIT = 2
  assert.match(render(), /Reset I²C error/)
  state.lastHeartbeatTs = 5000
  assert.doesNotMatch(render(), /Initialization failed/)
})

test('missing hardware hides stale tiles and placeholder pressure while keeping fault text', () => {
  const state = {
    status: { connected: true }, paramValues: {}, lastHeartbeatTs: 10000, sessionStartedAt: 1,
    named: { BARO_HEALT: 3, BARO_INIT: 2, BARO_P2P: 0, FRAME_ACT: 4, RPM_VALID: 0, ESC_TEMP1: 37 },
    lastKnown: { depth: { ts: 9999, value: 4.25 }, aux: { ts: 4000, value: 16.7 },
      water: { ts: 9999, value: 26.8 } },
    rpm: [], mode: 19, fwBehaviourRev: 20, depth: 4.25, battVolt2: NaN
  }
  const render = diveView(state)
  assert.match(render(), /Reset I/)
  assert.doesNotMatch(render(), />0\.0<|4\.25|16\.7|26\.8|37 \u00b0C/)
  Object.assign(state.named, { BARO_HEALT: 0, WTEMP: 26.8, RPM_VALID: 127 })
  state.lastKnown.aux.ts = 9999
  state.battVolt2 = 16.7
  for (const value of ['4.25','16.7','26.8','37 \u00b0C']) assert.ok(render().includes(value))
  state.lastHeartbeatTs = 1
  assert.doesNotMatch(render(), /4\.25|16\.7|26\.8|37 \u00b0C/)
})

test('Dive displays valid idle, signed and magnitude-only RPM with named temperatures', () => {
  const state = {
    status: { connected: true }, paramValues: {}, lastHeartbeatTs: 10000, sessionStartedAt: 1,
    named: { FRAME_ACT: 4, ESC_TEMP1: 0, ESC_TEMP7: 33, ESC_TEMP8: 44 },
    lastKnown: {}, rpm: [0, 0, -650, 500, 0, NaN, 0, NaN], magnitudeOnly: 8, mode: 19, fwBehaviourRev: 20
  }
  const html = diveView(state)().split('Thruster RPM')[1].split('Joystick')[0]
  assert.match(html, />M1<.*>0<.*>0 °C</)
  assert.match(html, />-650</)
  assert.ok(html.includes('|500|'))
  assert.match(html, />M6<.*>—<.*>M7<.*>33 °C</)
  assert.doesNotMatch(html, />M8<|44 °C/)
})

test('pool arm buttons explain missing telemetry and keep Disarm enabled', () => {
  const state = {
    status: { connected: true }, paramValues: { DSHOT_BIDIR: 1 }, lastHeartbeatTs: 10000, sessionStartedAt: 1,
    named: { FRAME_ACT: 4, RPM_VALID: 0, KILL_FAULT: NaN, BARO_HEALT: 3 },
    lastKnown: {}, rpm: [], mode: 19, fwBehaviourRev: 20, armed: false
  }
  const render = diveView(state)
  assert.match(render(), /data-disabled="yes">Arm</)
  assert.match(render(), /Arm blocked.*switch/)
  assert.match(render(), /Missing RPM.*M7/)
  state.armed = true
  assert.match(render(), /<div>Disarm</)
  assert.doesNotMatch(render(), /Arm blocked/)
})

test('one missing RPM warns by motor beside an enabled Arm when the other checks pass', () => {
  const state = {
    status: { connected: true }, paramValues: { DSHOT_BIDIR: 1, FS_BAT_ENABLE: 1, FS_BAT_VOLTAGE: 13.2, LEAK_EN: 1 },
    lastHeartbeatTs: 10000, sessionStartedAt: 1, battVolt2: 15.2, motorHealth: { ok: true, ts: 9990 },
    named: { FRAME_ACT: 4, RPM_VALID: 0x6f, KILL: 0, KILL_FAULT: 0, LEAK: 0, BARO_HEALT: 0 },
    lastKnown: {}, rpm: [], mode: 19, fwBehaviourRev: 20, armed: false
  }
  const render = diveView(state)
  assert.match(render(), /<div>Arm<\/div>/)
  assert.match(render(), /Missing RPM.*M5</)
  assert.doesNotMatch(render(), /Arm blocked/)
  state.named.RPM_VALID = 127
  assert.doesNotMatch(render(), /Missing RPM/)
})
