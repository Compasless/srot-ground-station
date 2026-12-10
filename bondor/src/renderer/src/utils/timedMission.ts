import { MoveType } from '../../../shared/protocol'

export interface TimedMove {
  op: string
  type: MoveType
  primary: number
  speed: number
  timeout: number
}

const translation = new Map([
  ['forward', MoveType.FORWARD], ['backward', MoveType.BACK],
  ['left', MoveType.STRAFE_LEFT], ['right', MoveType.STRAFE_RIGHT]
])

export function parseTimedMission(text: string): TimedMove[] {
  const root = JSON.parse(text.replace(/^\uFEFF/, ''))
  if (!root || Array.isArray(root) || root.version !== 1 || Object.keys(root).length !== 2 ||
      !Array.isArray(root.steps) || root.steps.length < 1 || root.steps.length > 32) {
    throw new Error('Expected version 1 and 1–32 mission steps')
  }
  return root.steps.map((step: Record<string, unknown>, index: number) => {
    const bad = (reason: string): never => { throw new Error(`Step ${index + 1}: ${reason}`) }
    if (!step || typeof step !== 'object' || typeof step.op !== 'string') bad('expected an operation object')
    const op = step.op as string
    const fields = Object.keys(step).length
    const number = (key: string, min: number, max: number, zero = true): number => {
      const value = step[key]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max ||
          (!zero && value === 0)) return bad(`invalid ${key}`)
      return value
    }
    const type = translation.get(op)
    if (type !== undefined && fields === 3) {
      const seconds = number('seconds', 0.1, 120)
      return { op, type, primary: seconds, speed: number('thrust', 0, 1, false), timeout: seconds + 5 }
    }
    if (fields === 2) {
      if (op === 'wait') {
        const seconds = number('seconds', 0.1, 120)
        return { op, type: MoveType.HOLD, primary: seconds, speed: 0, timeout: seconds + 5 }
      }
      if (op === 'yaw')
        return { op, type: MoveType.TURN, primary: number('degrees', -360, 360, false), speed: 0, timeout: 30 }
      if (op === 'depth')
        return { op, type: MoveType.DIVE, primary: number('meters', 0, 10), speed: 0, timeout: 30 }
    }
    return bad('unsupported operation or incorrect fields')
  })
}

export async function sequenceTimedMoves(
  moves: TimedMove[],
  execute: (move: TimedMove, index: number) => Promise<void>,
  disarm: () => Promise<boolean>
): Promise<void> {
  let failure: string | undefined
  try {
    for (const [index, move] of moves.entries()) await execute(move, index)
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  const confirmed = await disarm().catch(() => false)
  if (!confirmed) throw new Error([failure, 'Disarm unconfirmed'].filter(Boolean).join('. '))
  if (failure) throw new Error(failure)
}
