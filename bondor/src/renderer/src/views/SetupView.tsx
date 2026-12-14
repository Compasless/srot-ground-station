import { useBoardLive } from '../store/telemetry'
import { useEffect, useState } from 'react'
import { escTemperature, rpmLabel } from '../store/escReadings'
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Slider,
  Stack,
  Tab,
  Tabs,
  Typography
} from '@mui/material'
import { armBlockReason, rpmWarning, isLoRa, loRaFresh, temperatureHint, useLinkClock, useTelemetry, useThrottledTelemetry } from '../store/telemetry'
import { motorTestHold, type MotorProgress } from '../utils/motorTestHold'
import { knownThrusterFrame, thrusterRoles } from '../metadata/thrusterFrames'
import { ParamGroups } from '../components/ParamControls'
import PoolHealth from '../components/PoolHealth'
import { MAV_CMD, FlightMode } from '../../../shared/protocol'

function TabPanel({ value, index, children }: { value: number; index: number; children: React.ReactNode }): JSX.Element {
  return <Box hidden={value !== index} sx={{ pt: 2 }}>{value === index && children}</Box>
}

// ---- Sensors / calibration -------------------------------------------------
function SensorsTab(): JSX.Element {
  const sendCommand = useTelemetry((s) => s.sendCommand)
  const disarmed = useTelemetry(s => !s.armed)
  const connected = useBoardLive() && disarmed
  const lastMsg = useTelemetry((s) => s.statusText[s.statusText.length - 1])

  const cal = (p: number[]): void => sendCommand(MAV_CMD.PREFLIGHT_CALIBRATION, p)
  const POSITIONS = ['Level', 'Left', 'Right', 'Nose down', 'Nose up', 'Back']

  return (
    <Stack spacing={2} sx={{ maxWidth: 640 }}>
      {lastMsg && <Alert severity="info" variant="outlined">{lastMsg.text}</Alert>}
      <Card>
        <CardContent>
          <Typography variant="subtitle2" color="text.secondary" gutterBottom>
            Quick calibrations
          </Typography>
          <Stack direction="row" spacing={1.5} flexWrap="wrap" useFlexGap>
            <Button variant="outlined" disabled={!connected} onClick={() => cal([1, 0, 0, 0, 0, 0, 0])}>
              Gyro
            </Button>
            <Button variant="outlined" disabled={!connected} onClick={() => cal([0, 0, 0, 0, 2, 0, 0])}>
              Level horizon
            </Button>
            <Button variant="outlined" disabled={!connected} onClick={() => cal([0, 0, 1, 0, 0, 0, 0])}>
              Zero depth (baro)
            </Button>
            <Button variant="outlined" disabled={!connected} onClick={() => cal([0, 1, 0, 0, 0, 0, 0])}>
              Compass
            </Button>
          </Stack>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Typography variant="subtitle2" color="text.secondary" gutterBottom>
            Accelerometer — 6-point
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Start, then place the vehicle in each orientation and capture. Watch the message banner for prompts.
          </Typography>
          <Stack direction="row" spacing={1.5} flexWrap="wrap" useFlexGap>
            <Button variant="contained" disabled={!connected} onClick={() => cal([0, 0, 0, 0, 1, 0, 0])}>
              Start
            </Button>
            {POSITIONS.map((p, i) => (
              <Button
                key={p}
                variant="outlined"
                disabled={!connected}
                onClick={() => sendCommand(MAV_CMD.ACCELCAL_VEHICLE_POS, [i + 1, 0, 0, 0, 0, 0, 0])}
              >
                {p}
              </Button>
            ))}
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  )
}

// Live RPM for one motor. Kept in its own component reading a THROTTLED snapshot: the
// store rebuilds the rpm array on every burst, so subscribing to it from
// MotorsTab would re-render the whole tab (and its buttons/slider) at telemetry rate.
function MotorRpm({ index, live }: { index: number; live: boolean }): JSX.Element {
  const t = useThrottledTelemetry(10)
  const v = live ? Math.round(t.rpm[index]) : NaN
  return (
    <Typography
      variant="body2"
      sx={{ fontVariantNumeric: 'tabular-nums', color: !Number.isFinite(v) || v === 0 ? 'text.disabled' : v < 0 ? 'warning.main' : 'success.main' }}
    >
      {rpmLabel(v, t.magnitudeOnly, index)}
      <Typography component="span" variant="caption" sx={{ ml: 0.25, color: 'text.secondary' }}>
        rpm
      </Typography>
      <Typography component="span" variant="caption" display="block" color="text.secondary" title={temperatureHint(index)}>
        {escTemperature(t.named, index, live)}
      </Typography>
    </Typography>
  )
}

// ---- Motors: test / reverse / detect ---------------------------------------
function hallIsClear(s: ReturnType<typeof useTelemetry.getState>): boolean {
  return s.named.KILL === 0 && s.named.KILL_FAULT === 0
}

function motorReady(s: ReturnType<typeof useTelemetry.getState>, now = Date.now()): boolean {
  return s.status.connected && s.armed && knownThrusterFrame(s.named.FRAME_ACT) &&
    (s.mode === FlightMode.MANUAL || s.mode === FlightMode.STABILIZE) &&
    s.lastHeartbeatTs > 0 && now - s.lastHeartbeatTs < 2000 &&
    (!isLoRa(s) || loRaFresh(s, now)) && hallIsClear(s)
}

function MotorsTab(): JSX.Element {
  const armed = useTelemetry((s) => s.armed)
  const arm = useTelemetry((s) => s.arm)
  const setMode = useTelemetry((s) => s.setMode)
  const connected = useTelemetry((s) => s.status.connected)
  const activeFrame = useTelemetry((s) => s.named.FRAME_ACT)
  const requestedFrame = useTelemetry((s) => s.paramValues.FRAME_CLASS)
  const revision = useTelemetry((s) => s.fwBehaviourRev)
  const roles = thrusterRoles(activeFrame)
  const frameReady = knownThrusterFrame(activeFrame) || (revision >= 0 && revision < 20)
  const [throttle, setThrottle] = useState(15)
  const [progress, setProgress] = useState<MotorProgress>()
  const [reason, setReason] = useState('')
  const [test] = useState<ReturnType<typeof motorTestHold>>(() => motorTestHold(
    () => {
      const link = useTelemetry.getState()
      return {
        session: link.status.session, frame: link.named.FRAME_ACT,
        ready: motorReady(link)
      }
    },
    (motor, percent, session) => {
      void window.bondor.sendCommandLong({
        command: MAV_CMD.DO_MOTOR_TEST, params: [motor, 0, percent, 1], session
      }).catch(() => test.reject())
    },
    (step, message) => { setProgress(step); setReason(message ?? '') },
    () => performance.now()
  ))
  useEffect(() => {
    const unsubscribe = useTelemetry.subscribe((next, prev) => {
      test.check()
      if (next.acks === prev.acks) return
      const ack = next.acks[next.acks.length - 1]
      if (ack?.command === MAV_CMD.DO_MOTOR_TEST) {
        if (ack.result === 0) test.accept()
        else test.reject()
      }
    })
    const stopWhenHidden = (): void => { if (document.hidden) test.stop() }
    window.addEventListener('blur', test.stop)
    document.addEventListener('visibilitychange', stopWhenHidden)
    return () => {
      unsubscribe()
      window.removeEventListener('blur', test.stop)
      document.removeEventListener('visibilitychange', stopWhenHidden)
      test.stop()
    }
  }, [test])
  const now = useLinkClock()
  const ready = useTelemetry((s) => motorReady(s, now))
  const live = useTelemetry(s => s.lastHeartbeatTs > 0 && now - s.lastHeartbeatTs < 3000 && (!isLoRa(s) || loRaFresh(s, now)))
  const blocked = useTelemetry(s => !s.armed && armBlockReason(s, now))
  const rpmNotice = useTelemetry(s => !s.armed && rpmWarning(s, now))
  const hallClear = useTelemetry(hallIsClear)
  const canStart = ready && !progress && throttle !== 0

  return (
    <Stack spacing={2} sx={{ maxWidth: 720 }}>
      {blocked && <Alert severity="warning">{blocked}</Alert>}
      {live && armed && !hallClear && (
        <Alert severity="warning">Motor tests blocked. Check the kill switch and encoder in Health. Disarm before troubleshooting.</Alert>
      )}
      {rpmNotice && <Alert severity="warning">{rpmNotice}</Alert>}
      {!frameReady && <Alert severity="warning">Waiting for the active thruster frame from SROT.</Alert>}
      {activeFrame !== undefined && requestedFrame !== undefined && activeFrame !== requestedFrame &&
        <Alert severity="warning">Frame selection is pending reboot. Motor tests use active frame {activeFrame}.</Alert>}
      {activeFrame === 4 && <Alert severity="info">Mongla active. M8 is disabled. Verify each thrust direction before water testing.</Alert>}
      <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
        <Button variant="contained" color={armed ? 'error' : 'success'} disabled={!connected || !!blocked} onClick={() => { test.stop(); arm(!armed) }}>
          {armed ? 'Disarm' : 'Arm'}
        </Button>
        <Button variant="outlined" disabled={!ready || !!progress} onClick={() => setMode(FlightMode.MOTOR_DETECT)}>
          Run Motor Detect
        </Button>
        <Chip
          size="small"
          color={armed ? 'error' : 'default'}
          label={!live ? 'Board state unknown' : armed ? 'ARMED' : 'Disarmed'}
          variant={armed ? 'filled' : 'outlined'}
        />
      </Stack>

      <Card>
        <CardContent>
          <Typography variant="subtitle2" color="text.secondary" gutterBottom>
            Motor test · 10 s per motor · {throttle}%
          </Typography>
          <Slider value={throttle} onChange={(_e, v) => setThrottle(v as number)} min={-50} max={50}
            disabled={!!progress} valueLabelDisplay="auto" sx={{ maxWidth: 300 }} />
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
            <Button variant="contained" color="error" disabled={!progress} onClick={test.stop}>Stop</Button>
            <Button variant="outlined" disabled={!canStart}
              onClick={() => test.start(roles.map((_, i) => i + 1), throttle)}>Run all</Button>
            <Typography variant="body2" role="status">
              {progress ? `M${progress.motor} · ${progress.phase} · ${progress.remaining}s` : reason}
            </Typography>
          </Stack>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 1.5, mb: 1 }}>
            {roles.map((role, i) => (
              <Button key={i} variant="outlined" disabled={!canStart}
                onClick={() => test.start(i + 1, throttle)}
                sx={{ flexDirection: 'column', py: 1, lineHeight: 1.3,
                  bgcolor: progress?.motor === i + 1 ? 'action.selected' : undefined }}>
                <Typography variant="button" component="span">M{i + 1}</Typography>
                {role && <Typography variant="caption" component="span">{role}</Typography>}
                <MotorRpm index={i} live={connected && live} />
              </Button>
            ))}
          </Box>
          <Typography variant="caption" color="text.secondary">
            Requires a fresh armed MANUAL or STABILIZE heartbeat. Stop ends the request.
            Check RPM and disarm separately. Run all pauses one second between motors.
            |RPM| means direction unknown.
          </Typography>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Typography variant="subtitle2" color="text.secondary" gutterBottom>
            Thruster direction (reverse)
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
            Motor test requires arming. Hengla revision 19 supports Bondor-only MANUAL
            and motor tests with the normal companion identity configured. Older firmware
            can enter SURFACE after a previously connected companion disappears. Check
            the firmware revision and failsafe messages on the Dive tab before testing.
          </Typography>
          <ParamGroups groups={['Motors & Frame']} defaultOpen="Motors & Frame" />
        </CardContent>
      </Card>
    </Stack>
  )
}

// ---- Config: grouped params ------------------------------------------------
function ConfigTab(): JSX.Element {
  return (
    <Box sx={{ maxWidth: 760 }}>
      <ParamGroups groups={['Power', 'Failsafe', 'Pilot / Input', 'Lights & Buzzer', 'Servos & Payload', 'GPIO pins']} />
    </Box>
  )
}

export default function SetupView(): JSX.Element {
  const [tab, setTab] = useState(0)
  return (
    <Box>
      <Tabs value={tab} onChange={(_e, v) => setTab(v)}>
        <Tab label="Sensors" />
        <Tab label="Motors" />
        <Tab label="Config" />
        <Tab label="Health" />
      </Tabs>
      <TabPanel value={tab} index={0}>
        <SensorsTab />
      </TabPanel>
      <TabPanel value={tab} index={1}>
        {tab === 1 && <MotorsTab />}
      </TabPanel>
      <TabPanel value={tab} index={2}>
        <ConfigTab />
      </TabPanel>
      <TabPanel value={tab} index={3}>
        <PoolHealth />
      </TabPanel>
    </Box>
  )
}
