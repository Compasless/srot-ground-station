interface MotorTestSession {
  session?: number
  ready: boolean
}

export function motorTestHold(
  readSession: () => MotorTestSession,
  send: (motor: number, percent: number, session: number) => void
) {
  let hold: { motor: number; session: number; timer: ReturnType<typeof setInterval> } | undefined

  function stop(): void {
    if (!hold) return
    const previous = hold
    hold = undefined
    clearInterval(previous.timer)
    const current = readSession()
    if (current.ready && current.session === previous.session) {
      send(previous.motor, 0, previous.session)
    }
  }

  function start(motor: number, percent: number): void {
    const { session, ready } = readSession()
    if (hold || !ready || session === undefined) return
    const refresh = (): void => {
      const current = readSession()
      if (!current.ready || current.session !== session) {
        stop()
        return
      }
      send(motor, percent, session)
    }
    hold = { motor, session, timer: setInterval(refresh, 300) }
    refresh()
  }

  return { start, stop }
}
