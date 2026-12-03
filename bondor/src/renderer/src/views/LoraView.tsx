import { Alert, Card, CardContent, Chip, Stack, Typography } from '@mui/material'
import { isLoRa, loRaFresh, loRaLinkStatus, useLinkClock, useThrottledTelemetry } from '../store/telemetry'

function Stat({ label, value, unit }: { label: string; value: string; unit?: string }): JSX.Element {
  return (
    <Card sx={{ flex: 1, minWidth: 135 }}>
      <CardContent>
        <Typography variant="caption" color="text.secondary">{label}</Typography>
        <Typography variant="h5" sx={{ fontWeight: 700 }}>
          {value}{unit && value !== '—' && (
            <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>{unit}</Typography>
          )}
        </Typography>
      </CardContent>
    </Card>
  )
}

export default function LoraView(): JSX.Element {
  const state = useThrottledTelemetry(5)
  const now = useLinkClock()
  const detected = isLoRa(state)
  const lastSeen = state.loraLastFrameTs || state.lastKnown.radioTs
  const status = loRaLinkStatus(state.status.connected && (detected || !!lastSeen), state.loraLastFrameTs, now)
  const holding = !!lastSeen && (!state.status.connected || !loRaFresh(state, now))
  const age = lastSeen ? Math.max(0, now - lastSeen) : undefined
  const value = (name: string, decimals = 0, hideNegative = false): string => {
    const n = state.lastKnown.radio[name]
    return Number.isFinite(n) && (!hideNegative || n >= 0) ? n.toFixed(decimals) : '—'
  }
  const labels = {
    receiving: 'Receiving', delayed: 'Telemetry delayed', stale: 'Telemetry stale',
    waiting: 'Waiting for telemetry', offline: state.status.connected ? 'Bridge unavailable' : 'Disconnected'
  }

  return (
    <Stack spacing={2} sx={{ maxWidth: 780 }}>
      <Stack direction="row" spacing={1} alignItems="center">
        <Typography variant="h6">LoRa link</Typography>
        <Chip size="small" color={status === 'receiving' ? 'success' : status === 'stale' ? 'warning' : 'default'}
          label={labels[status]} />
        {holding && <Typography variant="body2" color="text.secondary">Last reported readings</Typography>}
      </Stack>
      {status === 'stale' && <Alert severity="warning">Current vehicle state is unknown.</Alert>}
      {!lastSeen && !detected && <Alert severity="info">Connect Bondor to the ground module’s USB port.</Alert>}
      <Stack direction="row" spacing={1.5} flexWrap="wrap" useFlexGap>
        <Stat label="Telemetry rate" value={value('LORA_HZ', 1)} unit="Hz" />
        <Stat label="Last telemetry" value={age === undefined ? '—' : age < 1000 ? String(age) : (age / 1000).toFixed(1)}
          unit={age !== undefined && age >= 1000 ? 's ago' : 'ms ago'} />
        <Stat label="Downlink delivery" value={value('LORA_DLQ', 0, true)} unit="%" />
        <Stat label="Uplink delivery" value={value('LORA_ULQ', 0, true)} unit="%" />
        <Stat label="Downlink RSSI" value={value('LORA_RSSI')} unit="dBm" />
        <Stat label="Downlink SNR" value={value('LORA_SNR', 1)} unit="dB" />
        <Stat label="Uplink SNR" value={value('LORA_USNR', 1)} unit="dB" />
        <Stat label="Last command receipt" value={value('LORA_RTT', 0, true)} unit="ms" />
        <Stat label="Received beacons" value={value('LORA_RX')} />
        <Stat label="Missed slots (last second)" value={value('LORA_MISS')} />
        <Stat label="Vehicle scheduler skips" value={value('LORA_SKIP')} />
        <Stat label="Stick updates received" value={value('LORA_STK')} />
        <Stat label="Uplink drops (since bridge boot)" value={value('UL_DROP')} />
      </Stack>
    </Stack>
  )
}
