import { useBoardLive } from '../store/telemetry'
import { useEffect, useState } from 'react'
import {
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  MenuItem,
  Stack,
  TextField,
  Typography
} from '@mui/material'
import { canSendDistance, useTelemetry, validDistanceMove } from '../store/telemetry'
import { MoveType, MAV_CMD, MavResult, FlightMode, moveAckLabel, moveAckToken } from '../../../shared/protocol'

const MOVES = [
  { v: MoveType.FORWARD, l: 'Forward', primary: 'duration s', speed: true },
  { v: MoveType.BACK, l: 'Back', primary: 'duration s', speed: true },
  { v: MoveType.STRAFE_LEFT, l: 'Strafe Left', primary: 'duration s', speed: true },
  { v: MoveType.STRAFE_RIGHT, l: 'Strafe Right', primary: 'duration s', speed: true },
  { v: MoveType.TURN, l: 'Turn', primary: 'degrees', speed: false },
  { v: MoveType.DIVE, l: 'Dive', primary: 'depth m', speed: true },
  { v: MoveType.ARC, l: 'Arc', primary: 'duration s', speed: true },
  { v: MoveType.STYLE, l: 'Style', primary: 'count', speed: false },
  { v: MoveType.STOP, l: 'Stop', primary: '', speed: false },
  { v: MoveType.HOLD, l: 'Wait (hold depth and heading)', primary: 'duration s', speed: false },
  { v: MoveType.DIST, l: 'Measured distance', primary: 'Signed distance (m)', speed: true }
]

export default function ModesView(): JSX.Element {
  const sendMove = useTelemetry((s) => s.sendMove)
  const sendCommand = useTelemetry((s) => s.sendCommand)
  const setMode = useTelemetry((s) => s.setMode)
  const acks = useTelemetry((s) => s.acks)
  const connected = useBoardLive()
  const armed = useTelemetry((s) => s.armed)
  const mode = useTelemetry((s) => s.mode)
  // Match Hengla admission. Mode selection remains available while disarmed.
  const moveReady = connected && armed && mode !== FlightMode.SURFACE
  const maneuverReady = moveReady && [
    FlightMode.MANUAL, FlightMode.ACRO, FlightMode.STABILIZE, FlightMode.DEPTH_HOLD
  ].includes(mode)
  const moveState = useTelemetry((s) => s.named.MV_STATE)
  const moveProgress = useTelemetry((s) => s.named.MV_PROG)

  const [type, setType] = useState<MoveType>(MoveType.FORWARD)
  // A turn's degrees and deg/s must never become a duration and throttle.
  const [drafts, setDrafts] = useState<Partial<Record<MoveType, { primary: string, speed: string }>>>({})
  const turning = type === MoveType.TURN
  const { primary, speed } = drafts[type] ?? { primary: '3', speed: turning ? '0' : '0.5' }
  const setPrimary = (value: string): void => setDrafts({ ...drafts, [type]: { primary: value, speed } })
  const setSpeed = (value: string): void => setDrafts({ ...drafts, [type]: { primary, speed: value } })
  const rate = Number(speed)
  const invalidRate = turning && (!speed.trim() || !(rate === 0 || (rate > 1 && rate <= 360)))
  const [aux, setAux] = useState('0')
  const [timeout, setTimeoutS] = useState('30')
  const [turnAbs, setTurnAbs] = useState(false)
  const [distanceAxis, setDistanceAxis] = useState(0)
  const [now, setNow] = useState(Date.now)
  const distanceReady = useTelemetry((s) => canSendDistance(s, now))
  const measured = type === MoveType.DIST
  useEffect(() => {
    if (!measured) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [measured])

  const def = MOVES.find((m) => m.v === type)!
  const moveAcks = acks.filter((a) => a.command === MAV_CMD.SROT_MOVE).slice(-8).reverse()

  const fire = (): void => {
    if (invalidRate) return
    const p = Number(primary) || 0
    const s = Number(speed) || 0
    let auxVal = Number(aux) || 0
    if (type === MoveType.TURN) auxVal = turnAbs ? 1 : 0
    if (measured) auxVal = distanceAxis
    sendMove(type, p, turning || def.speed ? s : 0, auxVal, Number(timeout) || 0)
  }

  return (
    <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' } }}>
      <Card>
        <CardContent>
          <Typography variant="h6" gutterBottom>
            SROT Move console
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            The board executes and brakes timed moves in AUTO. Turn takes a yaw rate and a relative
            or absolute heading. Moves require a live armed vehicle outside Surface mode.
          </Typography>
          <Stack spacing={2}>
            <TextField select label="Move" value={type} onChange={(e) => setType(Number(e.target.value))}>
              {MOVES.map((m) => (
                <MenuItem key={m.v} value={m.v}>
                  {m.l}
                </MenuItem>
              ))}
            </TextField>
            {def.primary && (
              <TextField
                label={def.primary}
                value={primary}
                onChange={(e) => setPrimary(e.target.value)}
              />
            )}
            {def.speed && (
              <TextField
                label={measured ? 'Velocity cap (m/s)' : 'speed 0..1'}
                value={speed}
                onChange={(e) => setSpeed(e.target.value)}
              />
            )}
            {measured && (
              <TextField select label="Axis" value={distanceAxis} onChange={(e) => setDistanceAxis(Number(e.target.value))}
                helperText={distanceReady ? undefined : 'Requires live distance capability and armed Depth Hold.'}>
                <MenuItem value={0}>Surge (forward / back)</MenuItem>
                <MenuItem value={1}>Sway (right / left)</MenuItem>
              </TextField>
            )}
            {type === MoveType.TURN && (
              <>
                <TextField
                  label="yaw rate deg/s (0 = default)"
                  error={invalidRate}
                  helperText={invalidRate ? 'Enter 0 for the default or a rate over 1 and up to 360 deg/s.' : undefined}
                  value={speed}
                  onChange={(e) => setSpeed(e.target.value)}
                />
                <TextField
                  select
                  label="Turn mode"
                  value={turnAbs ? 1 : 0}
                  onChange={(e) => setTurnAbs(Number(e.target.value) === 1)}
                >
                  <MenuItem value={0}>Relative (±° from now)</MenuItem>
                  <MenuItem value={1}>Absolute heading (shortest)</MenuItem>
                </TextField>
              </>
            )}
            {type === MoveType.ARC && (
              <TextField
                label="arc yaw rate deg/s (+right/−left)"
                value={aux}
                onChange={(e) => setAux(e.target.value)}
              />
            )}
            <TextField label="timeout s (0 = default)" value={timeout} onChange={(e) => setTimeoutS(e.target.value)} />
            <Button variant="contained" onClick={fire} disabled={!moveReady || invalidRate || (measured &&
              (!distanceReady || !validDistanceMove(Number(primary), Number(speed), distanceAxis, Number(timeout))))}>
              Send move
            </Button>
          </Stack>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Typography variant="subtitle2" color="text.secondary" gutterBottom>
            Move feedback (COMMAND_ACK)
          </Typography>
          {moveAcks.length === 0 && (
            <Typography variant="body2" color="text.secondary">
              No moves sent yet.
            </Typography>
          )}
          <Stack spacing={1}>
            {moveAcks.map((a, i) => (
              <Stack key={i} direction="row" spacing={1} alignItems="center">
                <Chip
                  size="small"
                  color={a.result === MavResult.ACCEPTED ? 'success' : a.result === MavResult.IN_PROGRESS ? 'info' : 'error'}
                  label={moveAckLabel(a)}
                />
                <Typography variant="body2">{a.progress}%</Typography>
                {moveAckToken(a.resultParam2) > 0 && (
                  <Typography variant="caption" color="text.secondary">
                    request {moveAckToken(a.resultParam2)}
                  </Typography>
                )}
                <Typography variant="caption" color="text.secondary">
                  {new Date(a.ts).toLocaleTimeString()}
                </Typography>
              </Stack>
            ))}
          </Stack>
          <Box sx={{ mt: 2 }}>
            <Typography variant="caption" color="text.secondary">
              Live: MV_STATE {moveState ?? '—'} · MV_PROG{' '}
              {moveProgress?.toFixed(2) ?? '—'}
            </Typography>
          </Box>
        </CardContent>
      </Card>

      <Card sx={{ gridColumn: { md: '1 / -1' } }}>
        <CardContent>
          <Typography variant="h6" gutterBottom>
            Maneuvers & modes
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Stunt spins (the ESP32 owns the maneuver and re-levels), the complex pattern, and quick
            mode switches. Spins and Pattern require an armed vehicle in Manual, Acro, Stabilize or Depth Hold.
          </Typography>
          <Stack direction="row" spacing={1.5} flexWrap="wrap" useFlexGap>
            <Button variant="outlined" disabled={!maneuverReady} onClick={() => sendCommand(MAV_CMD.USER_1, [1])}>
              Yaw spin
            </Button>
            <Button variant="outlined" disabled={!maneuverReady} onClick={() => sendCommand(MAV_CMD.USER_2, [1])}>
              Pitch flip
            </Button>
            <Button variant="outlined" disabled={!maneuverReady} onClick={() => sendCommand(MAV_CMD.USER_3, [1])}>
              Roll spin
            </Button>
            <Button variant="outlined" disabled={!maneuverReady} onClick={() => sendCommand(MAV_CMD.USER_4, [0])}>
              Pattern
            </Button>
            <Box sx={{ flexGrow: 1 }} />
            <Button variant="text" disabled={!connected} onClick={() => setMode(FlightMode.DEPTH_HOLD)}>
              Depth Hold
            </Button>
            <Button variant="text" color="warning" disabled={!connected} onClick={() => setMode(FlightMode.SURFACE)}>
              Surface
            </Button>
          </Stack>
        </CardContent>
      </Card>
    </Box>
  )
}
