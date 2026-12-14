import { Alert, Box, Card, CardContent, Chip, Stack, Typography } from '@mui/material'
import { isLoRa, poolHealth, useThrottledTelemetry } from '../store/telemetry'

type Row = [string, string, boolean?]

function StatusCard({ title, rows, note }: { title: string; rows: Row[]; note: string }): JSX.Element {
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="h6" gutterBottom>{title}</Typography>
        <Stack spacing={1} component="dl" sx={{ m: 0 }}>
          {rows.map(([label, value, warn]) => (
            <Stack key={label} component="div" direction="row" alignItems="center"
              justifyContent="space-between" gap={1} flexWrap="wrap">
              <Typography component="dt" variant="body2" color="text.secondary">{label}</Typography>
              <Chip component="dd" size="small" variant="outlined" label={value}
                color={value === 'Unknown' ? 'default' : warn ? 'warning' : 'primary'}
                sx={{ m: 0, fontVariantNumeric: 'tabular-nums' }} />
            </Stack>
          ))}
        </Stack>
        <Typography variant="caption" color="text.secondary" sx={{ mt: 2, display: 'block' }}>
          {note}
        </Typography>
      </CardContent>
    </Card>
  )
}

export default function PoolHealth(): JSX.Element {
  const state = useThrottledTelemetry(4)
  const h = poolHealth(state)
  return (
    <Stack spacing={2}>
      {!h.live ? <Alert severity="warning">Waiting for a fresh vehicle heartbeat and link.</Alert>
        : isLoRa(state) ? <Alert severity="info">LoRa carries limited diagnostics. Use TCP, direct USB or routed UDP for the full view.</Alert>
        : null}
      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 290px), 1fr))' }}>
        <StatusCard title="Hall kill switch" rows={[
          ['Power switch', h.hall, h.hall !== 'CLEAR'],
          ['Encoder', h.encoder, h.encoder === 'Fault'],
          ['Propulsion pack', h.pack]
        ]} note="CLEAR requires a live switch reading and a fault-free encoder. Pack voltage alone cannot establish the switch position." />
        <StatusCard title="Pico and ESCs" rows={[
          ['Pico identity', h.identity, h.identity === 'Unavailable'],
          ['Motor outputs', h.outputs, h.outputs === 'Unhealthy'],
          ['Valid RPM channels', h.valid, h.missing !== 'None'],
          ['Missing RPM', h.missing, h.missing !== 'None'],
          ['ESC warnings', h.warnings, h.warnings !== 'None']
        ]} note="Output health includes the Pico link and ESC checks. A valid zero RPM counts as a reading. See Motors for speeds and temperatures." />
        <StatusCard title="ICM and BNO" rows={[
          ['ICM sample', h.sample, h.sample === 'Stale'],
          ['Control attitude', h.control, h.control === 'Unavailable'],
          ['BNO reference', h.reference, h.reference === 'Unavailable'],
          ['ICM samples', h.samples],
          ['Missed samples', h.missed],
          ['I/O errors', h.errors],
          ['Control losses', h.losses],
          ['Maximum gap', h.gap]
        ]} note="An active control attitude can continue briefly without the BNO reference. Detailed gap reporting pauses during PID streaming." />
      </Box>
      <Typography variant="body2" color="text.secondary">
        Unknown means missing, expired or unsupported telemetry. These readings alone cannot confirm readiness to arm.
      </Typography>
    </Stack>
  )
}
