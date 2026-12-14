import { useEffect, useRef, useState } from 'react'
import {
  AppBar,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
  Toolbar,
  Typography
} from '@mui/material'
import LinkIcon from '@mui/icons-material/Link'
import LinkOffIcon from '@mui/icons-material/LinkOff'
import RefreshIcon from '@mui/icons-material/Refresh'
import { IconButton, InputAdornment } from '@mui/material'
import { isLoRa, loRaFresh, loRaLinkStatus, useLinkClock, useTelemetry } from '../store/telemetry'
import {
  DIRECT_USB_BAUD,
  TCP_HOST,
  TCP_PORT,
  FLIGHT_MODE_LABELS,
  type ConnectOptions,
  type SerialPortInfo
} from '../../../shared/protocol'

export default function ConnectionBar({ title }: { title: string }): JSX.Element {
  const feedback = useTelemetry((s) => s.feedback)
  const status = useTelemetry((s) => s.status)
  const armed = useTelemetry((s) => s.armed)
  const mode = useTelemetry((s) => s.mode)
  const connect = useTelemetry((s) => s.connect)
  const disconnect = useTelemetry((s) => s.disconnect)
  const lastHb = useTelemetry((s) => s.lastHeartbeatTs)
  const radio = useTelemetry(isLoRa)
  const lastRadio = useTelemetry((s) => s.loraLastFrameTs)
  const now = useLinkClock()
  const radioStatus = loRaLinkStatus(status.connected, lastRadio, now)
  const alive = radio ? loRaFresh({ loraLastFrameTs: lastRadio }, now) : lastHb > 0 && now - lastHb < 3000
  const radioLabel = { receiving: 'Link OK', delayed: 'LoRa delayed', stale: 'LoRa stale', waiting: 'Waiting for LoRa', offline: 'Offline' }
  const linkLabel = radio ? radioLabel[radioStatus] : alive ? 'Link OK' : status.connected ? 'No heartbeat' : 'Offline'
  const linkHealthy = radio ? radioStatus === 'receiving' : alive

  const connectButton = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<ConnectOptions['kind']>('tcp')
  const [tcpHost, setTcpHost] = useState(TCP_HOST)
  const [tcpPort, setTcpPort] = useState(String(TCP_PORT))
  const validTcp = !!tcpHost.trim() && /^\d+$/.test(tcpPort) && Number(tcpPort) > 0 && Number(tcpPort) <= 65535
  const [localPort, setLocalPort] = useState('14550')
  const [host, setHost] = useState('')
  const [port, setPort] = useState('14550')
  const [url, setUrl] = useState('ws://blueos.local:6040')
  const [ports, setPorts] = useState<SerialPortInfo[]>([])
  const [path, setPath] = useState('')
  const [baud, setBaud] = useState(String(DIRECT_USB_BAUD))

  const loadPorts = async (): Promise<void> => {
    const list = await window.bondor.listSerialPorts()
    setPorts(list)
    if (list.length && !list.some((p) => p.path === path)) setPath(list[0].path)
  }

  useEffect(() => {
    if (open && kind === 'serial') void loadPorts()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, kind])

  // Restore the last connection ONCE at mount. The useState initialisers above are
  // synchronous and IPC is not, so this cannot be done there.
  //
  // Restores the FIELDS ONLY -- it deliberately does not auto-connect. Bondor and
  // Mongla take turns on one UDP port, and an unattended reconnect at launch is
  // exactly how you end up silently starving a running mission (see the PORT
  // CONFLICT warning).
  useEffect(() => {
    let cancelled = false
    void window.bondor.getSettings().then((cfg) => {
      const last = cfg?.lastConnection
      if (cancelled || !last) return
      if (last.kind) setKind(last.kind)
      if (last.localPort !== undefined) setLocalPort(String(last.localPort))
      const tcp = last.kind === 'tcp' ? last : cfg.lastTcp
      if (tcp?.host) setTcpHost(tcp.host)
      if (tcp?.port) setTcpPort(String(tcp.port))
      if (last.kind === 'udp') {
        if (last.host !== undefined) setHost(last.host)
        if (last.port !== undefined) setPort(String(last.port))
      }
      if (last.path !== undefined) setPath(last.path)
      if (last.baud !== undefined) setBaud(String(last.baud))
      if (last.url !== undefined) setUrl(last.url)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const doConnect = (): void => {
    let opts: ConnectOptions
    if (kind === 'tcp') {
      if (!validTcp) return
      opts = { kind, host: tcpHost.trim(), port: Number(tcpPort) }
    } else if (kind === 'udp') {
      opts = {
        kind,
        localPort: Number(localPort) || 14550,
        host: host.trim() || undefined,
        port: host.trim() ? Number(port) || 14550 : undefined
      }
    } else if (kind === 'serial') {
      if (!path) return
      opts = { kind, path, baud: Number(baud) || DIRECT_USB_BAUD }
    } else {
      opts = { kind, url }
    }
    connect(opts)
    // Persist on ATTEMPT, not on success: the settings worth restoring are the ones
    // you typed, and a connection that failed is exactly the one you want back in
    // the fields to fix. Never persist the unimplemented transport.
    if (opts.kind !== 'mavlink2rest') void window.bondor.setSettings({ lastConnection: opts })
    setOpen(false)
  }

  const connected = status.connected
  const retrying = status.kind === 'tcp' && !connected && !!status.waiting

  return (
    <AppBar position="static" color="transparent" elevation={0}
      sx={{ borderBottom: (t) => `1px solid ${t.palette.divider}` }}>
      <Toolbar sx={{ gap: 1.5 }}>
        <Typography variant="h6" sx={{ fontWeight: 700 }}>
          {title}
        </Typography>
        <Box sx={{ flexGrow: 1 }} />

        {connected && alive && (
          <>
            <Chip
              size="small"
              color={armed ? 'error' : 'default'}
              variant={armed ? 'filled' : 'outlined'}
              label={armed ? 'ARMED' : 'DISARMED'}
            />
            <Chip size="small" variant="outlined" label={FLIGHT_MODE_LABELS[mode] ?? `Mode ${mode}`} />
          </>
        )}

        {connected && !alive && (
          <Chip size="small" variant="outlined" label="Vehicle state unknown" />
        )}
        <Chip
          size="small"
          color={linkHealthy ? 'success' : connected && (!radio || radioStatus === 'stale') ? 'warning' : 'default'}
          variant={linkHealthy ? 'filled' : 'outlined'}
          label={retrying ? (status.error ? 'Reconnecting' : 'Connecting') : linkLabel}
        />

        {status.error && (
          <Typography variant="caption" color="error" sx={{ maxWidth: 260 }} noWrap title={status.error}>
            {status.error} {retrying && status.waiting}
          </Typography>
        )}

        {/* A conflicting port is refused, so the running companion keeps its stream. */}
        {status.conflict && (
          <Chip
            size="small"
            color="error"
            variant="filled"
            label="PORT CONFLICT"
            title={status.conflict}
          />
        )}

        {/* Transport open but silent. On UDP `connected` cannot express this -- bind
            always succeeds -- so without this line a dead bridge and a wrong port
            both look like a healthy connection that simply shows nothing. */}
        {!status.error && status.waiting && (
          <Typography
            variant="caption"
            color="warning.main"
            sx={{ maxWidth: 320 }}
            noWrap
            title={status.waiting}
          >
            {status.waiting}
          </Typography>
        )}

        {connected || retrying ? (
          <Button color="inherit" startIcon={<LinkOffIcon />} onClick={disconnect}>
            Disconnect
          </Button>
        ) : (
          <Button ref={connectButton} variant="contained" startIcon={<LinkIcon />}
            onClick={(event) => {
              // MUI hides the app root before moving focus into the dialog.
              event.currentTarget.blur()
              setOpen(true)
            }}>
            Connect
          </Button>
        )}
      </Toolbar>
      {feedback && <Typography role="status" variant="body2" sx={{ px: 3, pb: 0.75 }}>{feedback}</Typography>}

      <Dialog ref={dialog} open={open} onClose={() => setOpen(false)} maxWidth="xs" fullWidth
        onTransitionExited={() => {
          const active = document.activeElement
          if (active instanceof HTMLElement && dialog.current?.contains(active)) active.blur()
        }}
        TransitionProps={{ onExited: () => connectButton.current?.focus() }}>
        <DialogTitle>Connect to SROT</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField select label="Transport" value={kind}
              onChange={(e) => setKind(e.target.value as ConnectOptions['kind'])}>
              <MenuItem value="tcp">TCP</MenuItem>
              <MenuItem value="serial">USB (serial)</MenuItem>
              <MenuItem value="udp">Direct UDP</MenuItem>
              <MenuItem value="mavlink2rest" disabled>
                BlueOS MAVLink2Rest (not implemented)
              </MenuItem>
            </TextField>

            {kind === 'tcp' && (
              <>
                <TextField label="Host" value={tcpHost} onChange={(e) => setTcpHost(e.target.value)} />
                <TextField label="Port" value={tcpPort} onChange={(e) => setTcpPort(e.target.value)} />
              </>
            )}
            <Typography variant="body2">Disconnect and close Bondor before starting a Mongla mission.</Typography>
            {kind === 'serial' && (
              <>
                <TextField
                  select
                  label="Port"
                  value={ports.some((p) => p.path === path) ? path : ''}
                  onChange={(e) => setPath(e.target.value)}
                  helperText={ports.length ? 'The SROT ESP32 USB port.' : 'No serial ports found — plug in the board, then refresh.'}
                  InputProps={{
                    endAdornment: (
                      <InputAdornment position="end" sx={{ mr: 3 }}>
                        <IconButton size="small" onClick={() => void loadPorts()}>
                          <RefreshIcon fontSize="small" />
                        </IconButton>
                      </InputAdornment>
                    )
                  }}
                >
                  {ports.map((p) => (
                    <MenuItem key={p.path} value={p.path}>
                      {p.path}
                      {p.friendlyName || p.manufacturer ? ` — ${p.friendlyName ?? p.manufacturer}` : ''}
                    </MenuItem>
                  ))}
                </TextField>
                <TextField select label="Baud" value={baud} onChange={(e) => setBaud(e.target.value)}
                  helperText="Use 115200 for SROT and the LoRa bridge. Select 1000000 only for firmware built for it.">
                  {[String(DIRECT_USB_BAUD), '57600', '230400', '460800', '921600', '1000000'].map((b) => (
                    <MenuItem key={b} value={b}>
                      {b}
                    </MenuItem>
                  ))}
                </TextField>
              </>
            )}

            {kind === 'udp' && (
              <>
                <TextField label="Listen port (local)" value={localPort}
                  onChange={(e) => setLocalPort(e.target.value)} helperText="Bind here; the router pushes to this port (default 14550)." />
                <TextField label="Vehicle host (optional)" value={host} placeholder="e.g. 192.168.2.2"
                  onChange={(e) => setHost(e.target.value)} helperText="Leave blank to auto-learn the peer from incoming packets." />
                {host.trim() && (
                  <TextField label="Vehicle port" value={port} onChange={(e) => setPort(e.target.value)} />
                )}
              </>
            )}
            {kind === 'mavlink2rest' && (
              <TextField label="MAVLink2Rest URL" value={url} onChange={(e) => setUrl(e.target.value)} />
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={doConnect} disabled={kind === 'tcp' && !validTcp}>
            Connect
          </Button>
        </DialogActions>
      </Dialog>
    </AppBar>
  )
}
