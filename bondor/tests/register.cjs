// Compile the repository's actual TypeScript modules for Node's built-in test runner.
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename
  })
  module._compile(outputText, filename)
}
exports.root = path.resolve(process.env.BONDOR_SOURCE_DIR || path.join(__dirname, '../src'))
exports.fresh = (relative) => {
  const name = path.join(exports.root, relative)
  delete require.cache[require.resolve(name)]
  return require(name)
}
exports.message = (name, fields = {}, session = 1) => ({
  id: 0, name, fields, ts: Date.now(), sourceSystem: 1, sourceComponent: 1, session
})
