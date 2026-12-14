interface MotorTestSession {
  session?: number
  ready: boolean
  frame?: number
}
export interface MotorProgress {
  motor: number
  remaining: number
  phase: 'requesting' | 'accepted' | 'neutral'
}

export function motorTestHold(
  readSession: () => MotorTestSession,
  send: (motor: number, percent: number, session: number) => void,
  progress: (p: MotorProgress | undefined, reason?: string) => void = () => {},
  clock = Date.now
) {
  let run: { timer: ReturnType<typeof setInterval>; session: number; frame?: number
    motor: number; neutral: boolean; accepted: boolean; lastAck: number } | undefined

  function stop(reason?: string): void {
    if (!run) return
    const previous = run
    run = undefined
    clearInterval(previous.timer)
    const current = readSession()
    if (!previous.neutral && current.ready && current.session === previous.session && current.frame === previous.frame) {
      send(previous.motor, 0, previous.session)
    }
    progress(undefined, reason)
  }

  function check(): void {
    if (!run) return
    const current = readSession()
    if (!current.ready || current.session !== run.session || current.frame !== run.frame)
      stop('Board state or link changed')
  }

  function start(selection: number | number[], percent: number): void {
    const { session, ready, frame } = readSession()
    const motors = Array.isArray(selection) ? [...selection] : [selection]
    if (run || !ready || session === undefined || !Number.isFinite(percent) || !percent ||
        Math.abs(percent) > 50 || !motors.length || motors.some(m => !Number.isInteger(m) || m < 1 || m > 8)) return
    let since = clock()
    let lastTick = since
    const refresh = (): void => {
      check()
      if (!run) return
      const now = clock()
      if (now < lastTick || now - lastTick > 750) return stop('Refresh interrupted')
      lastTick = now
      if (run.neutral) {
        if (now - since < 1000) return
        run.motor = motors.shift()!
        run.neutral = run.accepted = false
        since = now
        run.lastAck = now
      }
      if (now - run.lastAck >= 2000) return stop('No motor-test acknowledgement')
      if (now - since >= 10000) {
        if (!motors.length) return stop('Request complete')
        run.neutral = true
        send(run.motor, 0, session)
        progress({ motor: run.motor, remaining: 0, phase: 'neutral' })
        since = now
        return
      }
      send(run.motor, percent, session)
      progress({ motor: run.motor, remaining: Math.ceil((10000 - now + since) / 1000),
        phase: run.accepted ? 'accepted' : 'requesting' })
    }
    run = { motor: motors.shift()!, session, frame, timer: setInterval(refresh, 250),
      neutral: false, accepted: false, lastAck: since }
    refresh()
  }
  function accept(): void {
    if (run && !run.neutral) {
      run.accepted = true
      run.lastAck = clock()
    }
  }
  return { start, stop: () => stop('Request stopped'), check, accept, reject: () => stop('Motor test rejected') }
}
