const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const { root } = require('./register.cjs')

function bench() {
  let tick
  let now = 0
  let pads = []
  let link = { status: { connected: true, session: 7 }, lastHeartbeatTs: Date.now() }
  const sent = []
  const module = { exports: {} }
  const source = fs.readFileSync(root + '/renderer/src/joystick/useGamepad.ts', 'utf8')
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require: name => {
      if (name === 'react') return { useState: () => [0, () => {}], useEffect: f => f() }
      if (name === '../store/telemetry') return {
        useTelemetry: { getState: () => link }, isLoRa: () => false, loRaFresh: () => true
      }
      throw new Error(name)
    },
    navigator: { getGamepads: () => pads }, performance: { now: () => now },
    window: { bondor: { sendManualControl: c => sent.push({ ...c }) } },
    setInterval: (f, ms) => { if (ms === 40) tick = f; return 1 }, clearInterval: () => {}
  })
  module.exports.usePad()
  return {
    sent,
    setPads: value => { pads = value },
    setLink: value => { link = value },
    step: (ms = 40) => { now += ms; tick() },
    state: () => module.exports.usePad()
  }
}

const pad = (index = 0, id = 'pad', mapping = 'standard') => ({
  index, id, mapping, connected: true, axes: [0, -1, 0, 0], buttons: []
})

for (const loss of ['unplug', 'replacement', 'mapping', 'stall', 'session', 'link']) {
  test(`joystick disables on ${loss} and cannot resume automatically`, () => {
    const b = bench()
    b.setPads([pad()])
    b.step()
    b.state().setEnabled(true)
    b.step()
    assert.equal(b.sent.at(-1).x, 1000)
    if (loss === 'unplug') b.setPads([])
    if (loss === 'replacement') b.setPads([pad(0, 'other')])
    if (loss === 'mapping') b.setPads([pad(0, 'pad', '')])
    if (loss === 'session') b.setLink({ status: { connected: true, session: 8 } })
    if (loss === 'link') b.setLink({ status: { connected: false, session: 7 } })
    b.step(loss === 'stall' ? 250 : 40)
    assert.equal(b.state().enabled, false)
    if (!['session', 'link'].includes(loss)) {
      assert.equal(b.sent.at(-1).x, 0)
      assert.equal(b.sent.at(-1).z, 500)
    }
    const count = b.sent.length
    b.setPads([pad()])
    b.setLink({ status: { connected: true, session: 7 } })
    b.step()
    assert.equal(b.sent.length, count)
  })
}

test('unmapped pads cannot enable control or displace the selected standard pad', () => {
  const b = bench()
  b.setPads([pad(0, 'unmapped', '')])
  b.step()
  b.state().setEnabled(true)
  assert.equal(b.state().enabled, false)
  assert.equal(b.sent.length, 0)
  b.setPads([pad(0, 'unmapped', ''), pad(1, 'pilot')])
  b.step()
  b.state().setEnabled(true)
  b.step()
  b.setPads([pad(0, 'new'), pad(1, 'pilot')])
  b.step()
  assert.equal(b.state().enabled, true)
  assert.equal(b.state().name, 'pilot')
  b.state().setEnabled(false)
  assert.equal(b.sent.at(-1).x, 0)
})

test('STABILIZE joystick publishes four axes at 25 Hz and retires a silent board', () => {
  const b = bench()
  b.setLink({status:{connected:true,session:7},lastHeartbeatTs:Date.now(),armed:true,mode:0})
  b.setPads([{...pad(),axes:[1,-1,-1,0]}])
  b.step()
  b.state().setEnabled(true)
  for(let i=0;i<25;i++) b.step(40)
  assert.equal(b.sent.length,25)
  assert.deepEqual(b.sent[0],{session:7,x:1000,y:1000,z:500,r:-1000,buttons:0})
  b.setLink({status:{connected:true,session:7},lastHeartbeatTs:Date.now()-4000})
  b.step()
  assert.equal(b.state().enabled,false)
})
