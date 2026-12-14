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

test('one click sends exactly 40 nonzero refreshes and one neutral, then ends', t => {
  t.mock.timers.enable({apis:['setInterval','Date'],now:10000})
  const sent=[]
  const ctl=motorTestHold(()=>({session:1,ready:true}),(...args)=>sent.push([Date.now(),...args]))
  ctl.start(1,15)
  for(let n=0;n<60;++n){t.mock.timers.tick(250);ctl.accept()}
  assert.deepEqual(sent,Array.from({length:41},(_,i)=>[10000+250*i,1,i===40?0:15,1]))
})

test('sequence has a neutral interval, cancels on rejection and never resumes on a new session',t=>{
  t.mock.timers.enable({apis:['setInterval','Date'],now:10000})
  const sent=[]
  const ctl=motorTestHold(()=>({session:7,ready:true}),(...a)=>sent.push(a))
  ctl.start([1,2,3],-10)
  for(let n=0;n<43;++n){t.mock.timers.tick(250);ctl.accept()}
  t.mock.timers.tick(249)
  assert.deepEqual(sent.at(-1),[1,0,7])
  t.mock.timers.tick(1)
  assert.deepEqual(sent.at(-1),[2,-10,7])
  ctl.reject()
  t.mock.timers.tick(30000)
  assert.equal(sent.filter(a=>a[0]===2 && a[1]!==0).length,1)
  assert.ok(!sent.some(a=>a[0]===3))
})
