// The heartbeat must not outlive the operator's window, and a second window
// (macOS `activate`) must not register the IPC handlers twice. Runs the real
// src/main/index.ts against a stand-in electron module.
const assert = require('node:assert/strict')
const { test } = require('node:test')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const { root } = require('./register.cjs')

function loadMain() {
  const handlers = new Map(), appEvents = new EventEmitter(), windows = []
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super(); this.destroyed = false
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => this.destroyed, send() {}, setWindowOpenHandler() {}
      })
      windows.push(this)
    }
    static getAllWindows() { return windows.filter(w => !w.destroyed) }
    isDestroyed() { return this.destroyed }
    loadURL() {} loadFile() {} show() {}
    close() { this.destroyed = true; this.emit('closed') }
  }
  const startup = []
  const electron = {
    app: {
      disableHardwareAcceleration() { startup.push('software') },
      whenReady() { startup.push('ready'); return Promise.resolve() },
      on: (e, f) => appEvents.on(e, f), quit() {}
    },
    shell: { openExternal() {} },
    BrowserWindow,
    ipcMain: { handle(channel, fn) {
      // Electron itself throws here: "Attempted to register a second handler".
      if (handlers.has(channel)) throw new Error(`second handler for '${channel}'`)
      handlers.set(channel, fn)
    } }
  }
  const conn = require(root + '/main/mavlink/connection.ts')
  const calls = { disconnect: 0 }
  const original = conn.MavlinkConnection.prototype.disconnect
  conn.MavlinkConnection.prototype.disconnect = function () { calls.disconnect++; return original.call(this) }
  const load = Module._load
  Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest) }
  const index = root + '/main/index.ts'
  delete require.cache[require.resolve(index)]
  try { require(index) } finally { Module._load = load }
  const restore = () => { conn.MavlinkConnection.prototype.disconnect = original }
  return { handlers, appEvents, windows, calls, restore, startup }
}

const settle = () => new Promise(r => setImmediate(r))

for (const [what, end] of [
  ['the window closes', w => w.close()],
  ['the window stops responding', w => w.emit('unresponsive')],
  ['the renderer process dies', w => w.webContents.emit('render-process-gone', {}, { reason: 'crashed' })]
]) {
  test(`the connection ends when ${what}`, async t => {
    const m = loadMain(); t.after(m.restore)
    await settle()
    assert.equal(m.windows.length, 1)
    const before = m.calls.disconnect
    end(m.windows[0])
    assert.equal(m.calls.disconnect, before + 1)
  })
}

test('a second window after the last closed reuses one connection and one set of handlers', async t => {
  const m = loadMain(); t.after(m.restore)
  await settle()
  const registered = m.handlers.size
  assert.ok(registered >= 12)
  const firstConnect = m.handlers.get('bondor:connect')
  m.windows[0].close()
  assert.doesNotThrow(() => m.appEvents.emit('activate'))
  assert.equal(m.windows.length, 2)
  assert.equal(m.handlers.size, registered)
  assert.equal(m.handlers.get('bondor:connect'), firstConnect)
})


test('window creation keeps joystick polling active in the background', async t => {
  const m = loadMain(); t.after(m.restore)
  await settle()
  assert.equal(m.windows[0].options.webPreferences.backgroundThrottling, false)
})

test('software rendering is selected before Electron ready', async t => {
  const previous = process.env.BONDOR_GPU
  try {
    process.env.BONDOR_GPU = '0'
    const m = loadMain()
    t.after(m.restore)
    await settle()
    assert.deepEqual(m.startup, ['software', 'ready'])
  } finally {
    if (previous === undefined) delete process.env.BONDOR_GPU
    else process.env.BONDOR_GPU = previous
  }
})
