const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { root } = require('./register.cjs')

test('live chart leaves a gap and an absent legend when samples are missing', () => {
  const rows = [{ rpm: 10 }, { rpm: 20 }, { rpm: NaN }, { rpm: 30 }, { rpm: NaN }]
  const module = { exports: {} }
  const source = fs.readFileSync(root + '/renderer/src/components/LiveChart.tsx', 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX
  } }).outputText
  const element = ({ children }) => React.createElement('div', null, children)
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    if (name === './chartData') return require(root+'/renderer/src/components/chartData.ts')
    if (name === 'react') return {
      memo: component => component,
      useEffect() {}, useRef: initial => ({ current: Array.isArray(initial) ? rows : initial }), useState: () => [0, () => {}]
    }
    if (name === '@mui/material') return {
      Box: element, Stack: element, Typography: element,
      useTheme: () => ({ palette: { divider: '#888' } })
    }
    return require(name)
  } })
  const markup = renderToStaticMarkup(React.createElement(module.exports.default, {
    series: [{ key: 'rpm', label: 'RPM', color: '#aaa' }], sample: () => ({})
  }))
  const path = markup.match(/<path[^>]*d="([^"]*)"/)[1]
  assert.equal((path.match(/M/g) || []).length, 2)
  assert.equal((path.match(/L/g) || []).length, 1)
  assert.match(markup, /RPM —/)
  assert.doesNotMatch(markup, /NaN|Infinity/)
})

test('chart redraws at most four times per second, constrains SVG points to width and keeps gaps', () => {
  const { redrawDue, chartPoints } = require(root + '/renderer/src/components/chartData.ts')
  let paints=0, last=0
  for (let now=1;now<=1000;now++) {
    if (redrawDue(now,last)) { ++paints; last=now }
  }
  assert.equal(paints,4)
  const data=Array.from({length:4000},(_,i)=>({x:i===2000 ? NaN : i===3100 ? 10000 : i}))
  const points=chartPoints(data,'x',120)
  assert.ok(points.length<=240)
  assert.ok(points.some(p=>p.value===10000))
  assert.ok(points.find(p=>p.index>2000).move)
  assert.equal(points.at(-1).index,3999)
  assert.ok(points.every((p,i)=>i===0||p.index>points[i-1].index))
})

test('Analyze signal selector does not subscribe to every named packet', () => {
  const view=fs.readFileSync(root+'/renderer/src/views/AnalyzeView.tsx','utf8')
  assert.doesNotMatch(view,/useTelemetry\(\(s\) => s\.named\)/)
})
