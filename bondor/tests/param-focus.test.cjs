const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const { root } = require('./register.cjs')

test('inspecting a number cannot write back a stale draft on blur', () => {
  const sent = []
  const state = { paramValues: { RGB_BRIGHTNESS: 64 }, edits: {}, setParam: (...args) => sent.push(args) }
  const values = []
  let hook, field
  const useState = initial => {
    const i = hook++
    if (!(i in values)) values[i] = initial
    return [values[i], v => { values[i] = v }]
  }
  const element = (tag, props) => { if (tag === 'TextField') field = props }
  const source = fs.readFileSync(root + '/renderer/src/components/ParamControls.tsx', 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX
  } }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, require: name => {
    if (name === 'react') return { useState }
    if (name === 'react/jsx-runtime') return { jsx: element, jsxs: element }
    if (name === '@mui/material') return { TextField: 'TextField' }
    if (name === '../store/telemetry') return { useTelemetry: select => select(state) }
    if (name === '../metadata/srotParams') return { getParamMeta: () => ({ decimals: 0 }) }
    return {}
  } })
  const render = () => {
    hook = 0
    exports.ParamRow({ name: 'RGB_BRIGHTNESS' })
    return field
  }
  render().onFocus()
  render().onBlur()
  assert.deepEqual(sent, [])
  render().onFocus()
  state.paramValues.RGB_BRIGHTNESS = 63
  render().onBlur()
  assert.deepEqual(sent, [])
  render().onFocus()
  render().onChange({target:{value:'65'}})
  render().onBlur()
  assert.deepEqual(sent, [['RGB_BRIGHTNESS', 65]])
})
