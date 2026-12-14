import { useEffect, useMemo, useState } from 'react'
import {
  Box,
  Card,
  CardContent,
  Chip,
  List,
  ListItemButton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableRow,
  Typography
} from '@mui/material'
import { inspector, inspectorReading } from '../store/telemetry'

export default function InspectorView(): JSX.Element {
  const msgFields = inspector.fields
  const [selected, setSelected] = useState<string>('')
  // Re-render ~3 Hz so ages/rates/fields stay live (registry is non-reactive).
  const [tick, force] = useState(0)
  useEffect(() => {
    const t = setInterval(() => force((n) => n + 1), 333)
    return () => clearInterval(t)
  }, [])

  const names = useMemo(() => Object.keys(msgFields).sort(), [msgFields, tick])
  const active = selected && msgFields[selected] ? selected : names[0]
  const fields = active ? msgFields[active] : undefined
  const now = Date.now()
  const current = active ? inspectorReading(active, now) : undefined

  return (
    <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '320px 1fr' }, height: '100%' }}>
      <Card sx={{ minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <CardContent sx={{ pb: 0 }}>
          <Typography variant="subtitle2" color="text.secondary">
            Messages ({names.length})
          </Typography>
        </CardContent>
        <Box sx={{ overflow: 'auto', flex: 1 }}>
          <List dense>
            {names.map((n) => (
              <ListItemButton key={n} selected={active === n} onClick={() => setSelected(n)} sx={{ borderRadius: 2, mx: 1 }}>
                <Stack direction="row" justifyContent="space-between" sx={{ width: '100%' }}>
                  <Typography variant="body2" noWrap>
                    {n}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {inspectorReading(n, now).label}
                  </Typography>
                </Stack>
              </ListItemButton>
            ))}
          </List>
        </Box>
      </Card>

      <Card sx={{ minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <CardContent>
          <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
            <Typography variant="h6">{active ?? '—'}</Typography>
            {current && <Chip size="small" variant="outlined" color={current.stale ? 'warning' : 'default'} label={current.label} />}
            {current?.ageMs !== undefined && (
              <Typography variant="caption">
                Last received {(current.ageMs / 1000).toFixed(1)} s ago
                {current.intervalMs !== undefined && ' / last interval ' + current.intervalMs + ' ms'}
              </Typography>
            )}
          </Stack>
        </CardContent>
        <Box sx={{ overflow: 'auto', flex: 1, px: 2, pb: 2 }}>
          {fields ? (
            <Table size="small">
              <TableBody>
                {Object.entries(fields).map(([k, v]) => (
                  <TableRow key={k}>
                    <TableCell sx={{ fontFamily: 'monospace', color: 'text.secondary' }}>{k}</TableCell>
                    <TableCell sx={{ fontFamily: 'monospace' }}>
                      {Array.isArray(v) ? `[${v.join(', ')}]` : String(v)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <Typography variant="body2" color="text.secondary">
              No messages yet.
            </Typography>
          )}
        </Box>
      </Card>
    </Box>
  )
}
