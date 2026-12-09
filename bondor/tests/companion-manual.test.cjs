const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { root, fresh } = require('./register.cjs')

test('manual-capable firmware removes the saved-wildcard workaround while older firmware keeps its warning', () => {
  const state = {
    status: { connected: true }, paramValues: { FS_GCS_SYSID: 255, FS_GCS_COMPID: 191, FS_GCS_ENABLE: 1 },
    named: { COMP_SEEN: 1 }, lastHeartbeatTs: 10000, sessionStartedAt: 1,
    lastKnown: {}, rpm: [], mode: 19, fwBehaviourRev: 18
  }
  const module = { exports: {} }
  const source = fs.readFileSync(root + '/renderer/src/views/DiveView.tsx', 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX
  } }).outputText
  const element = ({ children, label }) => React.createElement('div', null, children, label)
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    if (name === '@mui/material') return new Proxy({}, { get: () => element })
    if (name === '../store/telemetry') return {
      useTelemetry: select => select(state), useThrottledTelemetry: () => state,
      useLinkClock: () => 10000, isLoRa: () => false
    }
    if (name === '../joystick/useGamepad') return { useGamepad: () => ({ last: {} }) }
    if (name.startsWith('../components/')) return { default: element }
    if (name === '../../../shared/protocol') return fresh('shared/protocol.ts')
    if (name === '../metadata/thrusterFrames') return fresh('renderer/src/metadata/thrusterFrames.ts')
    return require(name)
  } })
  const render = () => renderToStaticMarkup(React.createElement(module.exports.default))
  assert.match(render(), /Enable bench mode/)
  state.fwBehaviourRev = -1
  assert.match(render(), /Enable bench mode/)
  state.fwBehaviourRev = 19
  assert.doesNotMatch(render(), /Enable bench mode|Companion seen since startup/)
  state.paramValues.FS_GCS_COMPID = 0
  assert.match(render(), /Restore flight config/)
})
