import { Alert, Card, CardContent, Chip, Stack, Typography } from '@mui/material'
import { isLoRa, loRaFresh, useLinkClock, useThrottledTelemetry } from '../store/telemetry'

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
  const live = detected && loRaFresh(state, now)
  const value = (name: string, decimals = 0, hideNegative = false): string => {
    const n = state.named[name]
    return Number.isFinite(n) && (!hideNegative || n >= 0) ? n.toFixed(decimals) : '—'
  }
  const fresh = (name: string, decimals = 0, hideNegative = false): string =>
    live ? value(name, decimals, hideNegative) : '—'

  return (
    <Stack spacing={2} sx={{ maxWidth: 780 }}>
      <Stack direction="row" spacing={1} alignItems="center">
        <Typography variant="h6">LoRa link</Typography>
        <Chip size="small" color={live ? 'success' : detected ? 'warning' : 'default'}
          label={live ? 'Receiving' : detected ? 'Telemetry stale' : 'Bridge unavailable'} />
      </Stack>
      {detected && !live && <Alert severity="warning">Current vehicle state is unknown.</Alert>}
      {!detected && <Alert severity="info">Connect Bondor to the ground module’s USB port.</Alert>}
      <Stack direction="row" spacing={1.5} flexWrap="wrap" useFlexGap>
        <Stat label="Telemetry rate" value={fresh('LORA_HZ', 1)} unit="Hz" />
        <Stat label="Last telemetry" value={state.loraLastFrameTs ? String(Math.max(0, now - state.loraLastFrameTs)) : '—'} unit="ms ago" />
        <Stat label="Downlink delivery" value={fresh('LORA_DLQ', 0, true)} unit="%" />
        <Stat label="Uplink delivery" value={fresh('LORA_ULQ', 0, true)} unit="%" />
        <Stat label="Downlink RSSI" value={fresh('LORA_RSSI')} unit="dBm" />
        <Stat label="Downlink SNR" value={fresh('LORA_SNR', 1)} unit="dB" />
        <Stat label="Uplink SNR" value={fresh('LORA_USNR', 1)} unit="dB" />
        <Stat label="Last command receipt" value={fresh('LORA_RTT', 0, true)} unit="ms" />
        <Stat label="Received beacons" value={value('LORA_RX')} />
        <Stat label="Missed slots (last second)" value={fresh('LORA_MISS')} />
        <Stat label="Vehicle scheduler skips" value={value('LORA_SKIP')} />
        <Stat label="Stick updates received" value={value('LORA_STK')} />
        <Stat label="Dropped uplink requests" value={value('UL_DROP')} />
      </Stack>
    </Stack>
  )
}
