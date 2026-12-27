import { memo, useEffect, useMemo, useState } from 'react'
import {
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Stack,
  Typography
} from '@mui/material'
import { ParamRow } from '../components/ParamControls'
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord'
import StopIcon from '@mui/icons-material/Stop'
import DownloadIcon from '@mui/icons-material/Download'
import DeleteIcon from '@mui/icons-material/Delete'
import { useTelemetry } from '../store/telemetry'
import LiveChart, { type Series } from '../components/LiveChart'

const DEG = 180 / Math.PI
const PALETTE = ['#D0BCFF', '#7FCFB6', '#EFB8C8', '#FFB868', '#8AB4F8', '#F28B82', '#C58AF9', '#80CBC4']

// Fixed signals + dynamic NAMED_VALUE_FLOAT keys.
function currentSignals(): Record<string, number> {
  const s = useTelemetry.getState()
  const out: Record<string, number> = {
    roll: s.roll * DEG,
    pitch: s.pitch * DEG,
    yaw: s.yaw * DEG,
    depth: s.depth,
    battV: s.battVolt,
    battV2: s.battVolt2,
    battA: s.battCurr
  }
  s.rpm.forEach((r, i) => (out[`rpm${i + 1}`] = r))
  for (const [k, v] of Object.entries(s.named)) out[`nv:${k}`] = v
  return out
}

const imuSeries: Series[] = [
  { key: 'roll', label: 'Roll', color: '#D0BCFF' },
  { key: 'pitch', label: 'Pitch', color: '#7FCFB6' },
  { key: 'yaw', label: 'Yaw', color: '#EFB8C8' }
]
const rpmSeries: Series[] = Array.from({ length: 8 }, (_, i) => ({
  key: `rpm${i + 1}`,
  label: `M${i + 1}`,
  color: PALETTE[i % PALETTE.length]
}))

// The picker depends on names, never on their high-rate values. Reconcile
// the list once per second and preserve the last array when it is identical.
const SignalPicker = memo(function SignalPicker({ selected, change }: {
  selected: string[]
  change: React.Dispatch<React.SetStateAction<string[]>>
}) {
  const [keys, setKeys] = useState(() => Object.keys(currentSignals()))
  useEffect(() => {
    const timer = setInterval(() => {
      const next = Object.keys(currentSignals())
      setKeys(prev => prev.length === next.length && prev.every((k, i) => k === next[i]) ? prev : next)
    }, 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
      {keys.map(k => (
        <Chip key={k} size="small" label={k.replace('nv:', '')}
          color={selected.includes(k) ? 'primary' : 'default'}
          variant={selected.includes(k) ? 'filled' : 'outlined'}
          onClick={() => change(cur => cur.includes(k) ? cur.filter(x => x !== k) : [...cur, k].slice(0, 6))}
        />
      ))}
    </Stack>
  )
})

export default function AnalyzeView(): JSX.Element {
  const traceCapable = useTelemetry((s) => s.named.CTRL_CAP === 2)
  const [selected, setSelected] = useState<string[]>(['roll', 'pitch', 'yaw'])
  // Recorder state lives in the STORE, not here. Keeping it in component state meant
  // switching tabs unmounted the recorder and destroyed the flight you were capturing.
  const traceSetting = useTelemetry((s) => s.paramValues.CTRL_TRACE)
  const recording = useTelemetry((s) => s.recording)
  const wire = useTelemetry((s) => s.status.recording)
  const wireError = useTelemetry((s) => s.status.recordingError)
  const count = useTelemetry((s) => s.recCount)
  const startRec = useTelemetry((s) => s.startRecording)
  const stopRec = useTelemetry((s) => s.stopRecording)
  const clear = useTelemetry((s) => s.clearRecording)
  const recordingCsv = useTelemetry((s) => s.recordingCsv)
  const recordingEventsCsv = useTelemetry((s) => s.recordingEventsCsv)

  const series = useMemo(() => selected.map((k, i) =>
    ({ key: k, label: k.replace('nv:', ''), color: PALETTE[i] })), [selected])

  const download = (text: string, name: string, type: string): void => {
    const url = URL.createObjectURL(new Blob([text], { type }))
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    URL.revokeObjectURL(url)
  }
  // Two files sharing one t=0: the sample trace, and the event log (mode changes,
  // arm/disarm, statustexts and every command sent). "Which mode was it in when that
  // happened" is the question these exist to answer, so they must line up.
  const exportCsv = (): void => {
    const stamp = Date.now()
    const csv = recordingCsv()
    if (csv) download(csv, `bondor-log-${stamp}.csv`, 'text/csv')
    const ev = recordingEventsCsv()
    if (ev) download(ev, `bondor-events-${stamp}.csv`, 'text/csv')
  }

  return (
    <Stack spacing={2} sx={{ maxWidth: 860 }}>
      {/* Keep recorder controls above the changing list of telemetry names. */}
      <Card>
        <CardContent>
          <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
            <Typography variant="subtitle2" color="text.secondary">
              Black box
            </Typography>
            {recording ? (
              <Button variant="contained" color="error" startIcon={<StopIcon />} onClick={() => { stopRec(); exportCsv() }}>
                Stop and save
              </Button>
            ) : (
              <Button variant="contained" startIcon={<FiberManualRecordIcon />} onClick={startRec}>
                Record
              </Button>
            )}
            <Button variant="outlined" startIcon={<DownloadIcon />} disabled={!count || recording} onClick={exportCsv}>
              Export CSV
            </Button>
            <Button variant="text" color="inherit" startIcon={<DeleteIcon />} disabled={!count || recording} onClick={clear}>
              Clear
            </Button>
            <Box sx={{ flexGrow: 1 }} />
            <Chip
              size="small"
              color={recording ? 'error' : 'default'}
              variant={recording ? 'filled' : 'outlined'}
              label={`${count} samples${recording ? ' · REC' : ''}`}
            />
          </Stack>
          <Typography variant="caption" color={wireError ? 'error' : 'text.secondary'} sx={{ mt: 1, display: 'block', overflowWrap: 'anywhere' }}>
            {wireError ? `The wire is ${wireError}` : wire ? `The whole wire is recorded by itself, whatever this window does: ${wire}` : 'The whole wire is recorded by itself from the first frame on.'}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ mt: 1, display: 'block' }}>
            {traceCapable || traceSetting !== undefined
              ? 'Enable the PID recording stream for 20 Hz targets, outputs and motor commands. Check boardUs for gaps.'
              : 'CSV at 20 Hz. Unavailable PID targets and outputs stay blank.'}
          </Typography>
          {traceSetting !== undefined && <ParamRow name="CTRL_TRACE" />}
          <Typography variant="caption" color="text.secondary">
            Record leaves the board settings unchanged.
          </Typography>
        </CardContent>
      </Card>

      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' } }}>
        <Card>
          <CardContent>
            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
              IMU attitude (°)
            </Typography>
            <LiveChart symmetric series={imuSeries} sample={currentSignals} windowSec={15} height={160} />
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
              Motor RPM
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Speeds without direction plot as magnitudes. Check the RPM direction flags in the recording.
            </Typography>
            <LiveChart series={rpmSeries} sample={currentSignals} windowSec={15} height={160} />
          </CardContent>
        </Card>
      </Box>

      <Card>
        <CardContent>
          <Typography variant="subtitle2" color="text.secondary" gutterBottom>
            Custom signals ({selected.length}/6)
          </Typography>
          <SignalPicker selected={selected} change={setSelected} />
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <LiveChart series={series} sample={currentSignals} windowSec={15} height={240} />
        </CardContent>
      </Card>
    </Stack>
  )
}
