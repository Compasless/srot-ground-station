import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  FormControlLabel,
  MenuItem,
  Slider,
  Stack,
  Switch,
  TextField,
  Typography
} from '@mui/material'
import { isLoRa, loRaFresh, useLinkClock, useTelemetry, useThrottledTelemetry } from '../store/telemetry'
import { useGamepad } from '../joystick/useGamepad'
import AttitudeIndicator from '../components/AttitudeIndicator'
import HeadingIndicator from '../components/HeadingIndicator'
import StatusConsole from '../components/StatusConsole'
import {
  FLIGHT_MODE_LABELS,
  FlightMode,
  FW_BEHAVIOUR_REV_REQUIRED,
  COMPANION_COMPONENT_ID,
  FS_GCS_WILDCARD,
  GCS_COMPONENT_ID,
  GCS_SYSTEM_ID
} from '../../../shared/protocol'

const DEG = 180 / Math.PI

function Tile({ label, value, unit, sub, warn, reserveCaption }: {
  label: string; value: string; unit?: string; sub?: string; warn?: boolean; reserveCaption?: boolean
}): JSX.Element {
  return (
    <Card sx={{ flex: 1, minWidth: 96 }}>
      <CardContent sx={{ py: 1.2, '&:last-child': { pb: 1.2 } }}>
        <Typography variant="caption" color="text.secondary">
          {label}
        </Typography>
        <Typography variant="h6" sx={{ fontWeight: 700, lineHeight: 1.2, color: warn ? 'error.main' : 'text.primary' }}>
          {value}
          {unit && (
            <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>
              {unit}
            </Typography>
          )}
        </Typography>
        {(sub || reserveCaption) && (
          <Typography component="div" variant="caption" color="text.secondary" sx={{ minHeight: '1.4em' }}>
            {sub}
          </Typography>
        )}
      </CardContent>
    </Card>
  )
}

// Live-param slider that reads the current value and writes on commit.
function PilotSlider({ name, label, min, max, step, unit }: { name: string; label: string; min: number; max: number; step: number; unit?: string }): JSX.Element {
  const value = useTelemetry((s) => s.paramValues[name])
  const setParam = useTelemetry((s) => s.setParam)
  const disabled = value === undefined
  return (
    <Box sx={{ minWidth: 150, flex: 1 }}>
      <Stack direction="row" justifyContent="space-between">
        <Typography variant="caption" color="text.secondary">
          {label}
        </Typography>
        <Typography variant="caption">
          {disabled ? '—' : value.toFixed(2)}
          {unit}
        </Typography>
      </Stack>
      <Slider
        size="small"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={disabled ? min : value}
        onChangeCommitted={(_e, v) => setParam(name, v as number)}
      />
    </Box>
  )
}

const QUICK_MODES = [FlightMode.MANUAL, FlightMode.STABILIZE, FlightMode.DEPTH_HOLD]
const SELECTABLE_MODES = [
  FlightMode.MANUAL,
  FlightMode.STABILIZE,
  FlightMode.ACRO,
  FlightMode.DEPTH_HOLD,
  FlightMode.AUTO,
  FlightMode.SURFACE
]

export default function DiveView(): JSX.Element {
  const t = useThrottledTelemetry(15) // hot snapshot @15 Hz (decoupled from msg rate)
  const arm = useTelemetry((s) => s.arm)
  const setMode = useTelemetry((s) => s.setMode)
  const reboot = useTelemetry((s) => s.reboot)
  const gp = useGamepad()
  const now = useLinkClock()

  const radio = isLoRa(t)
  const connected = t.status.connected && (!radio || loRaFresh(t, now))
  const measurementsLive = connected && (radio || (t.lastHeartbeatTs > 0 && now - t.lastHeartbeatTs < 3000))
  const flags = t.named.LORA_VALID
  const { attitude, depth, water, power, aux, leak } = t.lastKnown
  const isCurrent = (sample: { ts: number } | undefined): boolean =>
    measurementsLive && !!sample && sample.ts >= t.sessionStartedAt && now - sample.ts < 2500
  const attitudeLive = isCurrent(attitude) && (flags === undefined || !!(flags & 32))
  const depthLive = isCurrent(depth) && (flags === undefined || !!(flags & 16))
  const waterLive = isCurrent(water) && (flags === undefined || !!(flags & 16))
  const heldLabel = (sample: { ts: number } | undefined, live: boolean): string | undefined =>
    sample && !live ? 'Last known' : undefined

  const fsSys = t.paramValues.FS_GCS_SYSID
  const fsComp = t.paramValues.FS_GCS_COMPID
  const fsEnabled = (t.paramValues.FS_GCS_ENABLE ?? 0) > 0
  const compSeen = t.named.COMP_SEEN
  const companionMismatch =
    connected && fsEnabled && fsSys !== undefined && fsComp !== undefined &&
    (compSeen === undefined || compSeen > 0.5) &&
    ((fsSys !== 0 && fsSys !== GCS_SYSTEM_ID) || (fsComp !== 0 && fsComp !== GCS_COMPONENT_ID))
  // Bench mode is ON when the compid is wildcarded, i.e. any GCS -- including us --
  // satisfies the companion failsafe.
  const benchMode = fsEnabled && fsComp === FS_GCS_WILDCARD
  const setParam = useTelemetry((s) => s.setParam)

  return (
    <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', lg: '1fr 340px' }, height: '100%', minHeight: 0 }}>
      {/* Left: instruments + controls. Scrolls INTERNALLY if it doesn't fit, so the
          command panel is never clipped; the page/tab itself still doesn't scroll. */}
      <Stack spacing={2} sx={{ minWidth: 0, minHeight: 0, overflowY: 'auto', pr: 0.5 }}>
        <Card>
          <CardContent>
            <Stack direction="row" spacing={3} alignItems="center" flexWrap="wrap" useFlexGap>
              <Stack spacing={0.5} sx={{ minWidth: 190 }}>
                {attitude ? (
                  <Stack direction="row" spacing={2} flexWrap="wrap" useFlexGap sx={{ opacity: attitudeLive ? 1 : 0.6 }}>
                    <AttitudeIndicator roll={attitude.roll} pitch={attitude.pitch} size={190} />
                    <HeadingIndicator heading={(attitude.yaw * DEG + 360) % 360} size={190} />
                  </Stack>
                ) : <Box sx={{ display: 'grid', placeItems: 'center', minHeight: 190, width: 190 }}>
                  <Typography color="text.secondary">Attitude unavailable</Typography>
                </Box>}
                <Typography variant="caption" color="text.secondary" sx={{ minHeight: '1.4em' }}>
                  {attitude && !attitudeLive && 'Last known attitude and heading'}
                </Typography>
              </Stack>
              <Stack direction="row" spacing={1.5} flexWrap="wrap" useFlexGap sx={{ flex: 1 }}>
                <Tile reserveCaption label="Depth" value={depth ? depth.value.toFixed(2) : '—'} unit="m" sub={heldLabel(depth, depthLive)} />
                <Tile reserveCaption label="Battery 1" value={power ? power.voltage.toFixed(1) : '—'} unit="V"
                  sub={heldLabel(power, isCurrent(power)) ?? (power && power.current >= 0 ? `${power.current.toFixed(1)} A` : undefined)} />
                <Tile reserveCaption label="Battery 2" value={aux ? aux.value.toFixed(1) : '—'} unit="V"
                  sub={heldLabel(aux, isCurrent(aux))} />
                <Tile reserveCaption label="Water" value={water ? water.value.toFixed(1) : '—'} unit="°C" sub={heldLabel(water, waterLive)} />
                {/* Baro peak-to-peak over the board's jitter window (fw rev 5). Published
                    UNGATED precisely so it can explain why Water/Depth just went to '—':
                    over ~15 mbar the board declares the barometer unhealthy and refuses
                    DEPTH_HOLD/AUTO. On a healthy bench this reads a few mbar. */}
                <Tile
                  label="Baro p2p"
                  value={
                    t.named['BARO_P2P'] !== undefined ? t.named['BARO_P2P'].toFixed(1) : '—'
                  }
                  unit="mbar"
                  warn={(t.named['BARO_P2P'] ?? 0) > 15}
                />
                <Tile reserveCaption label="Leak" value={leak ? (leak.value ? 'LEAK' : 'dry') : '—'}
                  sub={heldLabel(leak, isCurrent(leak))} warn={!!leak?.value} />
                {/* Firmware behaviour revision. Below FW_BEHAVIOUR_REV_REQUIRED, MOVE_STOP
                    coasts -- stop and abort apply ZERO braking thrust -- and duburi_ws has
                    removed the host-side brake that used to cover it. Warn on the tile so
                    it is impossible to miss on the pre-dive screen. -1 = the board has not
                    answered our AUTOPILOT_VERSION probe yet. */}
                <Tile
                  label="Firmware"
                  value={t.fwBehaviourRev < 0 ? '—' : `rev ${t.fwBehaviourRev}`}
                  sub={
                    t.fwBehaviourRev < 0
                      ? 'no reply'
                      : t.fwBehaviourRev < FW_BEHAVIOUR_REV_REQUIRED
                        ? 'STOP COASTS'
                        : 'brakes on stop'
                  }
                  warn={t.fwBehaviourRev >= 0 && t.fwBehaviourRev < FW_BEHAVIOUR_REV_REQUIRED}
                />
              </Stack>
            </Stack>
          </CardContent>
        </Card>

        <Card>
          <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
            {/* THE COMPANION FAILSAFE DOES NOT COUNT BONDOR.
                FS_GCS_SYSID/FS_GCS_COMPID scope the board's companion-lost failsafe to
                ONE named source -- by default 255/191, which is duburi_ws. Bondor is
                255/190, so our 1 Hz heartbeat never feeds that timer however healthy
                the link looks.
                The board only latches `companion seen` once that named source has
                appeared, so a Bondor-only session on a freshly-booted board is fine --
                and that is why this never reproduces on a bench where duburi_ws is
                never run. But once duburi_ws HAS connected in this power cycle,
                arming with only Bondor connected trips "Failsafe: surfacing (companion
                lost)" ~5 s later, which switches out of MANUAL into SURFACE and drives
                the four VERTICAL thrusters (5-8) up. That reads as "arming spun the
                motors on its own". */}
            {companionMismatch && (
              <Alert severity="warning" sx={{ mb: 1.5 }}>
                <b>{compSeen === undefined ? 'Companion heartbeat status unavailable.' : 'Companion seen since startup.'}</b>{' '}
                The failsafe expects {fsSys}/{fsComp}. Bondor sends {GCS_SYSTEM_ID}/{GCS_COMPONENT_ID}.
                If the board has seen the configured companion and later loses it while armed,
                it can enter SURFACE and drive the vertical thrusters. Confirm the companion link before arming.
                <Box sx={{ mt: 1 }}>
                  <Button
                    size="small"
                    variant="outlined"
                    color="warning"
                    disabled={!connected}
                    onClick={() => setParam('FS_GCS_COMPID', FS_GCS_WILDCARD)}
                  >
                    Enable bench mode (saved FS_GCS_COMPID = 0)
                  </Button>
                </Box>
              </Alert>
            )}

            {/* BENCH MODE. Motor-direction work needs DO_MOTOR_TEST, which the firmware
                hard-gates on armed -- so "Bondor alone" genuinely requires arming, and
                arming requires the companion failsafe to be satisfiable by us.
                Wildcarding the compid does exactly that and nothing more: the failsafe
                still runs, it just accepts any component on the configured sysid.
                The board's params::set() writes this PARAM_SET to NVS immediately.
                Reboot is not a restore. Keep the persisted scope visible and require an
                explicit restoration of the companion identity before autonomous use. */}
            {benchMode && (
              <Alert severity="info" sx={{ mb: 1.5 }}>
                <b>Bench mode active</b> — FS_GCS_COMPID is wildcarded, so Bondor&apos;s own
                heartbeat satisfies the companion failsafe. Arming, motor test and motor
                direction all work with Bondor alone. <b>Not for an autonomous run:</b> a
                dead companion can no longer be told apart from a live GCS, so the vehicle
                can continue satisfying this failsafe. <b>This setting is saved immediately
                and survives a board reboot.</b> Restore the flight identity below before an
                autonomous run, then read back FS_GCS_COMPID = {COMPANION_COMPONENT_ID}. Skipping
                Save does not make this temporary.
                <Box sx={{ mt: 1 }}>
                  <Button
                    size="small"
                    variant="outlined"
                    disabled={!connected}
                    onClick={() => setParam('FS_GCS_COMPID', COMPANION_COMPONENT_ID)}
                  >
                    Restore flight config (FS_GCS_COMPID = {COMPANION_COMPONENT_ID})
                  </Button>
                </Box>
              </Alert>
            )}
            <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
              <Button variant="contained" color={t.armed ? 'error' : 'success'} disabled={!connected} onClick={() => arm(!t.armed)}>
                {t.armed ? 'Disarm' : 'Arm'}
              </Button>
              {QUICK_MODES.map((m) => (
                <Button
                  key={m}
                  size="small"
                  variant={t.mode === m ? 'contained' : 'outlined'}
                  disabled={!connected}
                  onClick={() => setMode(m)}
                >
                  {FLIGHT_MODE_LABELS[m]}
                </Button>
              ))}
              <TextField
                select
                size="small"
                label="Mode"
                value={SELECTABLE_MODES.includes(t.mode) ? t.mode : ''}
                disabled={!connected}
                onChange={(e) => setMode(Number(e.target.value) as FlightMode)}
                sx={{ minWidth: 140 }}
              >
                {SELECTABLE_MODES.map((m) => (
                  <MenuItem key={m} value={m}>
                    {FLIGHT_MODE_LABELS[m]}
                  </MenuItem>
                ))}
              </TextField>
              <Box sx={{ flexGrow: 1 }} />
              <Button variant="text" color="inherit" size="small" disabled={!connected} onClick={reboot}>
                Reboot
              </Button>
            </Stack>
          </CardContent>
        </Card>

        {/* Kept ABOVE the joystick/pilot cards: this column scrolls, and as the last
            card the RPM readout sat below the fold on a short window — you had to know
            to scroll for the one number that tells you the thrusters are actually
            running. Zeros are dimmed so a live value stands out at a glance. */}
        <Card>
          <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
              Thruster RPM
            </Typography>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(8, 1fr)', gap: 1 }}>
              {t.rpm.map((r, i) => (
                <Box key={i} sx={{ textAlign: 'center' }}>
                  <Typography variant="caption" color="text.secondary">
                    M{i + 1}
                  </Typography>
                  <Typography
                    variant="body2"
                    sx={{
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                      color: r === 0 ? 'text.disabled' : r < 0 ? 'warning.main' : 'text.primary'
                    }}
                  >
                    {r}
                  </Typography>
                </Box>
              ))}
            </Box>
          </CardContent>
        </Card>

        <Card>
          <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
            <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mb: 1 }}>
              <Typography variant="subtitle2" color="text.secondary">
                Joystick
              </Typography>
              <Chip
                size="small"
                color={gp.connected ? 'success' : 'default'}
                variant={gp.connected ? 'filled' : 'outlined'}
                label={gp.connected ? gp.name.slice(0, 24) || 'Connected' : 'No gamepad'}
              />
              <FormControlLabel
                control={<Switch checked={gp.enabled} disabled={!gp.connected || !connected} onChange={(e) => gp.setEnabled(e.target.checked)} />}
                label="Control"
              />
              <Box sx={{ flexGrow: 1 }} />
              <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
                x{gp.last.x} y{gp.last.y} z{gp.last.z} r{gp.last.r}
              </Typography>
            </Stack>
            <Stack direction="row" spacing={2} flexWrap="wrap" useFlexGap>
              <PilotSlider name="JS_GAIN_DEFAULT" label="Gain" min={0} max={1} step={0.05} />
              <PilotSlider name="PILOT_YAW_RATE" label="Yaw rate" min={0} max={180} step={5} unit="°/s" />
              <PilotSlider name="PILOT_SPEED" label="Speed" min={0} max={2} step={0.05} />
              <PilotSlider name="PILOT_EXPO" label="Expo" min={0} max={1} step={0.05} />
            </Stack>
          </CardContent>
        </Card>

      </Stack>

      {/* Right: the only scrolling region */}
      <Box sx={{ minHeight: 0, height: '100%' }}>
        <StatusConsole />
      </Box>
    </Box>
  )
}
