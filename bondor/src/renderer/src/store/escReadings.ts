// Hengla sends optional signed ESC_STATUS, two unsigned banks, then RPM_VALID.
// The banks carry no timestamp. Consume each once, within the same burst
// (normally 200 ms between bursts). Never use a sticky ESC_PRES as validity.
const BURST_MS = 150

interface Bank {
  ts: number
  rpm: number[]
  count?: number[]
  timeUsec?: number
}

function recent(bank: Bank | undefined, ts: number): bank is Bank {
  return !!bank && ts >= bank.ts && ts - bank.ts < BURST_MS
}

export class EscReadings {
  private signed = new Map<number, Bank>()
  private unsigned = new Map<number, Bank>()
  private hasValidity = false
  readonly stamps = new Array<number>(8).fill(0)

  status(index: number, rpm: number[], timeUsec: number, ts: number, previous: number[]): number[] | undefined {
    if (index !== 0 && index !== 4) return
    this.signed.set(index, { ts, rpm, timeUsec })
    // LoRa and older controllers transmit only ESC_STATUS. Once the board
    // announces RPM_VALID, wait for its mask before publishing any new sample.
    if (this.hasValidity) return
    const next = [...previous]
    for (let i = 0; i < 4; ++i) {
      next[index + i] = Number.isFinite(rpm[i]) ? rpm[i] : NaN
      this.stamps[index + i] = ts
    }
    return next
  }

  bank(index: number, rpm: number[], count: number[], ts: number): void {
    this.unsigned.set(index, { ts, rpm, count })
  }

  commit(mask: number, bootMs: number, ts: number): { rpm: number[]; magnitudeOnly: number } {
    this.hasValidity = true
    const rpm = new Array<number>(8).fill(NaN)
    let magnitudeOnly = 0
    const valid = Number.isInteger(mask) && mask >= 0 && mask <= 255 ? mask : 0
    for (const base of [0, 4]) {
      const bank = this.unsigned.get(base)
      const signed = this.signed.get(base)
      for (let i = 0; i < 4; ++i) {
        const channel = base + i
        if (!(valid & (1 << channel))) continue
        if (recent(bank, ts) && bank.count?.[i] !== 1) continue
        if (recent(signed, ts) && signed.timeUsec === bootMs * 1000 && Number.isFinite(signed.rpm[i])) {
          rpm[channel] = signed.rpm[i]
          this.stamps[channel] = signed.ts
        } else if (recent(bank, ts)) {
          const value = bank.rpm[i]
          if (!Number.isInteger(value) || value < 0 || value > 65535) continue
          rpm[channel] = value
          this.stamps[channel] = bank.ts
          if (value !== 0) magnitudeOnly |= 1 << channel
        }
      }
    }
    this.unsigned.clear()
    this.signed.clear()
    return { rpm, magnitudeOnly }
  }
}

// ESC_TELEMETRY.temperature is zero-filled on SROT. Only the per-ESC EDT
// named value measures temperature. It expires independently in the store.
export function escTemperature(named: Record<string, number>, index: number, live = true): string {
  if (!live || (Number.isInteger(named.RPM_VALID) && !(named.RPM_VALID & (1 << index)))) return '\u2014 \u00b0C'
  const c = named[`ESC_TEMP${index + 1}`]
  return Number.isFinite(c) ? `${c} °C` : '— °C'
}

export function rpmLabel(rpm: number, magnitudeOnly: number, index: number): string {
  if (!Number.isFinite(rpm)) return '—'
  return magnitudeOnly & (1 << index) ? `|${rpm}|` : String(rpm)
}
