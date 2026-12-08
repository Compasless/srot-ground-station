const assert = require('node:assert/strict')
const { test } = require('node:test')
const { fresh, message } = require('./register.cjs')

// A SROT_MOVE request may carry a token (param6). Its ACKs return
// result_param2 = (token << 8) | detail (srot-control-board#119).
const tokened = (token, detail) => (token << 8) | detail

test('a tokened move ACK still gives its failure detail', () => {
  const p = fresh('shared/protocol.ts')
  const p2 = tokened(0x7fffff, p.MoveFailureDetail.TIMED_OUT)
  assert.ok(p2 > 0 && p2 < 2 ** 31)
  assert.equal(p.moveAckDetail(p2), p.MoveFailureDetail.TIMED_OUT)
  assert.equal(p.moveAckToken(p2), 0x7fffff)
})

test('an ACK without a token reads as before', () => {
  const p = fresh('shared/protocol.ts')
  assert.equal(p.moveAckDetail(p.MoveFailureDetail.NOT_STARTED), p.MoveFailureDetail.NOT_STARTED)
  assert.equal(p.moveAckToken(p.MoveFailureDetail.NOT_STARTED), 0)
  assert.equal(p.moveAckDetail(0), 0)
  assert.equal(p.moveAckToken(0), 0)
  assert.equal(p.moveAckDetail(Number.NaN), 0)
  assert.equal(p.moveAckToken(-1), 0)
})

test('the label of a tokened failure names the reason, not the raw number', () => {
  const p = fresh('shared/protocol.ts')
  const failed = { result: p.MavResult.FAILED, resultParam2: tokened(42, p.MoveFailureDetail.TIMED_OUT) }
  assert.equal(p.moveAckLabel(failed), 'TIMED OUT')
  assert.equal(p.moveAckLabel({ result: p.MavResult.FAILED, resultParam2: p.MoveFailureDetail.NOT_STARTED }), 'DID NOT START')
  assert.equal(p.moveAckLabel({ result: p.MavResult.FAILED, resultParam2: tokened(42, 0) }), 'FAILED')
  assert.equal(p.moveAckLabel({ result: p.MavResult.ACCEPTED, resultParam2: tokened(42, 4) }), 'DONE')
})

test('the store keeps the whole result_param2 of a tokened ACK', t => {
  global.window = { bondor: { onMessage: () => {}, onStatus: () => {}, getStatus: async () => ({ connected: true, kind: 'udp', session: 1 }) } }
  t.after(() => { delete global.window })
  const { useTelemetry } = fresh('renderer/src/store/telemetry.ts')
  const p = fresh('shared/protocol.ts')
  useTelemetry.getState().setStatus({ connected: true, kind: 'udp', session: 1 })
  useTelemetry.getState().ingest(message('COMMAND_ACK', { command: 31000, result: 4, progress: 0, resultParam2: tokened(9, 1) }))
  const ack = useTelemetry.getState().acks.at(-1)
  assert.equal(p.moveAckToken(ack.resultParam2), 9)
  assert.equal(p.moveAckLabel(ack), 'TIMED OUT')
})
