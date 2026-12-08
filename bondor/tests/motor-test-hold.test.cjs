const assert = require('node:assert/strict')
const { test } = require('node:test')
const { fresh } = require('./register.cjs')
const { motorTestHold } = fresh('renderer/src/utils/motorTestHold.ts')

test('a stopped hold sends zero once and retires its refresh timer', t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const sends = []
  const hold = motorTestHold(() => ({ session: 7, ready: true }), (...args) => sends.push(args))
  hold.start(3, 12)
  hold.start(4, 12)
  t.mock.timers.tick(300)
  hold.stop()
  hold.stop()
  t.mock.timers.tick(900)
  assert.deepEqual(sends, [[3, 12, 7], [3, 12, 7], [3, 0, 7]])
})

test('a stale or replaced connection cannot inherit an old hold', t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const sends = []
  let state = { session: 7, ready: true }
  const hold = motorTestHold(() => state, (...args) => sends.push(args))
  hold.start(2, 10)
  state = { session: 8, ready: true }
  t.mock.timers.tick(300)
  state.ready = false
  hold.start(2, 10)
  state.ready = true
  t.mock.timers.tick(900)
  assert.deepEqual(sends, [[2, 10, 7]])
})
