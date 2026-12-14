const assert = require('node:assert/strict')
const { test } = require('node:test')
const { fresh } = require('./register.cjs')

test('hardware acceleration defaults off on Linux Wayland before startup, with opt-in override', () => {
  const { configureGraphics }=fresh('main/graphics.ts')
  for(const [platform,env,expected] of [
    ['linux',{WAYLAND_DISPLAY:'wayland-0'},true],
    ['linux',{XDG_SESSION_TYPE:'wayland'},true],
    ['linux',{XDG_SESSION_TYPE:'x11'},false],
    ['win32',{WAYLAND_DISPLAY:'wayland-0'},false],
    ['linux',{WAYLAND_DISPLAY:'wayland-0',BONDOR_GPU:'1'},false],
    ['linux',{BONDOR_GPU:'0'},true]
  ]) {
    let disabled=false
    configureGraphics({disableHardwareAcceleration(){disabled=true}},platform,env)
    assert.equal(disabled,expected)
  }
})
