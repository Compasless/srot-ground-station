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
    if (name === 'react') return {
      useEffect() {}, useRef: () => ({ current: rows }), useState: () => [0, () => {}]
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
