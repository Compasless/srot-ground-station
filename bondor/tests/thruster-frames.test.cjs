const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { root, fresh } = require('./register.cjs')

test('active frame selects the owner order and removes inactive outputs', () => {
  const { thrusterRoles, knownThrusterFrame } = fresh('renderer/src/metadata/thrusterFrames.ts')
  for (const invalid of [undefined, NaN, Infinity, -1, 4.5, 5]) assert.equal(knownThrusterFrame(invalid), false)
  assert.deepEqual(thrusterRoles(4), [
    'Bow depth · CCW', 'Bow sway · CW', 'Stern sway · CCW', 'Stern depth · CW',
    'Stern axial · CCW', 'Starboard roll · CCW', 'Port roll · CW'
  ])
  assert.equal(thrusterRoles(1).length, 5)
  assert.equal(thrusterRoles(3).length, 7)
  assert.equal(thrusterRoles(0).length, 8)
  const meta = fresh('renderer/src/metadata/srotParams.ts').getParamMeta('FRAME_CLASS')
  assert.equal(meta.options.find(row => row.value === 4).label, 'Mongla · owner numbering')
})

test('Motors tab follows the active frame during a pending parameter change', () => {
  const state = { armed: true, lastHeartbeatTs: 900, status: { connected: true }, named: { FRAME_ACT: 4 },
    paramValues: { FRAME_CLASS: 0 }, fwBehaviourRev: 20 }
  const source = fs.readFileSync(root + '/renderer/src/views/SetupView.tsx', 'utf8') + '\nexport { MotorsTab }\n'
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX
  } }).outputText
  const module = { exports: {} }
  const element = ({ children, label }) => React.createElement('div', null, children, label)
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    if (name === '@mui/material') return new Proxy({}, { get: (_, key) =>
      key === 'Button' ? ({ children, disabled }) => React.createElement('button', { disabled }, children) : element })
    if (name === '../store/escReadings') return fresh('renderer/src/store/escReadings.ts')
    if (name === '../store/telemetry') return {
      rpmWarning: require(root + '/renderer/src/store/telemetry.ts').rpmWarning,
      armBlockReason: require(root + '/renderer/src/store/telemetry.ts').armBlockReason,
      temperatureHint: require(root + '/renderer/src/store/telemetry.ts').temperatureHint,
      isLoRa: () => false, useLinkClock: () => 1000, useTelemetry: select => select(state), useThrottledTelemetry: () => ({ rpm: [0, -150], named: { ESC_TEMP1: 31 }, magnitudeOnly: 0 })
    }
    if (name === '../utils/motorTestHold') return fresh('renderer/src/utils/motorTestHold.ts')
    if (name === '../metadata/thrusterFrames') return fresh('renderer/src/metadata/thrusterFrames.ts')
    if (name === '../../../shared/protocol') return fresh('shared/protocol.ts')
    if (name.startsWith('../components/')) return { ParamGroups: element }
    return require(name)
  } })
  const render = () => renderToStaticMarkup(React.createElement(module.exports.MotorsTab))
  assert.match(render(), /Mongla active/)
  assert.match(render(), /Run all/)
  assert.match(render(), />Stop</)
  assert.match(render(), /31 °C/)
  assert.match(render(), /-150/)
  assert.match(render(), /M7<\/span>|>M7</)
  assert.doesNotMatch(render(), />M8</)
  state.lastHeartbeatTs = 0
  assert.doesNotMatch(render(), /31 \u00b0C|-150/)
  state.named = {}
  assert.match(render(), /Waiting for the active thruster frame/)
  assert.match(render(), /<button disabled=""/)
})
