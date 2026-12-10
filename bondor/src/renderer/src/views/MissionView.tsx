import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Card, CardContent, Stack, TextField, Typography } from '@mui/material'
import { FlightMode, MAV_CMD, MavResult, moveAckLabel, moveAckToken } from '../../../shared/protocol'
import { isLoRa, loRaFresh, useLinkClock, useTelemetry } from '../store/telemetry'
import { parseTimedMission, sequenceTimedMoves, TimedMove } from '../utils/timedMission'

const state = useTelemetry.getState
const delay = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms))
const fresh = (stamp: number, now: number, ms: number): boolean => stamp > 0 && now >= stamp && now - stamp < ms

function activeLink(s: ReturnType<typeof state>, now: number): boolean {
  return s.status.connected && fresh(s.lastHeartbeatTs, now, 3000) && (!isLoRa(s) || loRaFresh(s, now))
}

function ready(s: ReturnType<typeof state>, now: number): boolean {
  return activeLink(s, now) && s.armed && fresh(s.moveTokenCapTs, now, 3000) &&
    [FlightMode.MANUAL, FlightMode.STABILIZE, FlightMode.DEPTH_HOLD].includes(s.mode)
}

async function confirmedDisarm(session: number | undefined): Promise<boolean> {
  const sentAt = Date.now()
  const deadline = performance.now() + 4200
  let retryAt = 0
  while (performance.now() < deadline) {
    const s = state()
    if (!s.status.connected || s.status.session !== session) return false
    if (s.lastHeartbeatTs > sentAt && !s.armed) return true
    if (performance.now() >= retryAt) {
      void window.bondor.sendCommandLong({ command: MAV_CMD.COMPONENT_ARM_DISARM, params: [0], session }).catch(() => {})
      retryAt = performance.now() + 700
    }
    await delay(80)
  }
  return false
}

export default function MissionView(): JSX.Element {
  const [text, setText] = useState('')
  const [result, setResult] = useState('')
  const [running, setRunning] = useState(false)
  const [failed, setFailed] = useState(false)
  const task = useRef<AbortController>()
  const now = useLinkClock()
  const readyToRun = useTelemetry((s) => ready(s, now))
  useEffect(() => () => task.current?.abort(), [])

  const start = async (): Promise<void> => {
    if (task.current) return
    const s = state()
    if (!ready(s, Date.now())) return
    let moves: TimedMove[]
    try {
      moves = parseTimedMission(text)
    } catch (error) {
      setFailed(true)
      setResult(String(error))
      return
    }
    const session = s.status.session
    const abort = new AbortController()
    task.current = abort
    setRunning(true)
    setFailed(false)
    const check = (): ReturnType<typeof state> => {
      const current = state()
      if (abort.signal.aborted) throw new Error('Mission cancelled')
      if (current.status.session !== session || !activeLink(current, Date.now()))
        throw new Error('Mission link lost')
      if (!current.armed || current.mode === FlightMode.SURFACE)
        throw new Error('Vehicle disarmed or entered SURFACE')
      return current
    }
    try {
      await sequenceTimedMoves(moves, async (move, index) => {
        setResult(`Step ${index + 1}/${moves.length} · ${move.op}`)
        const capDeadline = performance.now() + 2600
        while (!fresh(check().moveTokenCapTs, Date.now(), 3000)) {
          if (performance.now() >= capDeadline) throw new Error('Move capability became stale')
          await delay(80)
        }
        const previous = check().acks.at(-1)?.seq ?? 0
        const token = state().sendMove(move.type, move.primary, move.speed, 0, move.timeout, true)
        if (token === undefined) throw new Error('Vehicle did not advertise move tokens')
        const deadline = performance.now() + (move.timeout + 3) * 1000
        while (performance.now() < deadline) {
          const terminal = check().acks.find((ack) => ack.seq > previous &&
            ack.command === MAV_CMD.SROT_MOVE && ack.result !== MavResult.IN_PROGRESS &&
            moveAckToken(ack.resultParam2) === token)
          if (terminal) {
            if (terminal.result !== MavResult.ACCEPTED)
              throw new Error(`Step ${index + 1} · ${move.op} · ${moveAckLabel(terminal)}`)
            return
          }
          await delay(80)
        }
        throw new Error(`Step ${index + 1} did not return a terminal result`)
      }, () => confirmedDisarm(session))
      setResult('Mission complete. Disarm confirmed.')
    } catch (error) {
      setFailed(true)
      setResult(String(error))
    } finally {
      task.current = undefined
      setRunning(false)
    }
  }

  return (
    <Card>
      <CardContent>
        <Stack spacing={2}>
          <Typography variant="h6">Timed mission</Typography>
          <Typography color="text.secondary">
            Arm in Manual, Stabilize, or Depth Hold. Wait steps hold depth and heading.
            Keep Bondor connected while it runs. Use the onboard Pi for untethered missions.
          </Typography>
          <Stack direction="row" spacing={1}>
            <Button component="label" disabled={running}>
              Open JSON
              <input type="file" accept=".json,application/json" hidden onChange={async (event) => {
                const file = event.target.files?.[0]
                if (!file) return
                try {
                  const source = await file.text()
                  const moves = parseTimedMission(source)
                  setText(source)
                  setFailed(false)
                  setResult(`${moves.length} steps loaded`)
                } catch (error) {
                  setText('')
                  setFailed(true)
                  setResult(String(error))
                }
              }} />
            </Button>
            <Button variant="contained" disabled={!readyToRun || !text.trim() || running} onClick={() => void start()}>
              Run mission
            </Button>
            <Button color="error" disabled={!running} onClick={() => task.current?.abort()}>
              Stop and disarm
            </Button>
          </Stack>
          <TextField label="Mission JSON" multiline minRows={8} value={text} disabled={running}
            placeholder={'{"version":1,"steps":[{"op":"wait","seconds":5}]}'}
            onChange={(event) => setText(event.target.value)} />
          {result && <Alert severity={failed ? 'error' : 'info'}>{result}</Alert>}
        </Stack>
      </CardContent>
    </Card>
  )
}
