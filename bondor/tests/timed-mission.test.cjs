const assert = require('node:assert/strict')
const { test } = require('node:test')
const { fresh } = require('./register.cjs')
const { MoveType } = fresh('shared/protocol.ts')
const { parseTimedMission, sequenceTimedMoves } = fresh('renderer/src/utils/timedMission.ts')
const file = (...steps) => JSON.stringify({ version: 1, steps })

test('water-test JSON maps into existing timed moves, including depth and timed HOLD', () => {
  const plan = parseTimedMission(file(
    ...['forward', 'backward', 'left', 'right'].map(op => ({ op, seconds: 2, thrust: 0.2 })),
    { op: 'wait', seconds: 5 }, { op: 'yaw', degrees: -15 }, { op: 'depth', meters: 0.3 }
  ))
  assert.deepEqual(plan.map(({ type }) => type), [MoveType.FORWARD, MoveType.BACK, MoveType.STRAFE_LEFT,
    MoveType.STRAFE_RIGHT, MoveType.HOLD, MoveType.TURN, MoveType.DIVE])
  assert.deepEqual(plan.map(({ primary }) => primary), [2, 2, 2, 2, 5, -15, 0.3])
  assert.equal(plan[0].speed, 0.2)
  assert.ok(plan[4].timeout > plan[4].primary)
  for (const bad of [
    { op: 'wait', seconds: 0 }, { op: 'wait', seconds: 56 }, { op: 'depth', meters: -1 }, { op: 'yaw', degrees: false },
    { op: 'left', seconds: 2, thrust: 0.2, extra: true }, { op: 'unknown' }
  ]) assert.throws(() => parseTimedMission(file({ op: 'wait', seconds: 5 }, bad)), /Step 2/)
})

test('a mission awaits each result, stops after a refusal, and checks disarm', async () => {
  const plan = parseTimedMission(file({ op: 'wait', seconds: 5 }, { op: 'yaw', degrees: 15 }))
  const order = []
  let release
  const held = new Promise(resolve => { release = resolve })
  const pending = sequenceTimedMoves(plan, async move => {
    order.push(move.op)
    await held
    throw new Error('denied')
  }, async () => { order.push('disarm'); return true })
  assert.deepEqual(order, ['wait'])
  release()
  await assert.rejects(pending, /denied/)
  assert.deepEqual(order, ['wait', 'disarm'])
  await assert.rejects(sequenceTimedMoves(plan, async () => {}, async () => false), /Disarm unconfirmed/)
})
