// The board's packed named values, read back as NAMED_VALUE_FLOAT messages.
//
// Bondor never asks for this form, but it shares the vehicle's link with the companion, which
// does, and the board has one link and sends each value once. Layout: Hengla's
// src/comms/packed_names.h. The board tells the names, so none is copied here.
export const TUNNEL = 385
const VALUES = 0xa701
const NAMES = 0xa702
const ASK_EVERY_MS = 1000

export interface NamedValue {
  timeBootMs: number
  name: string
  value: number
}

export class PackedNames {
  private epoch = -1
  private names = new Map<number, string>()
  private asked = -ASK_EVERY_MS

  /** `ask` requests the names again; it is called at most once a second. */
  constructor(private ask: () => void) {}

  read(payloadType: number, payload: number[], length: number, now: number): NamedValue[] {
    const data = Buffer.from(payload).subarray(0, length)
    if ((payloadType !== VALUES && payloadType !== NAMES) || data.length < 3) return []
    const epoch = data.readUInt16LE(0)
    if (epoch !== this.epoch) {
      // A new boot numbers its names afresh.
      this.epoch = epoch
      this.names.clear()
    }
    if (payloadType === NAMES) {
      const names = data.toString('latin1', 3).split('\0').slice(0, -1)
      names.forEach((name, i) => this.names.set(data[2] + i, name))
      return []
    }
    if (data.length < 6) return []
    const timeBootMs = data.readUInt32LE(2)
    const values: NamedValue[] = []
    let unknown = false
    for (let at = 6; at + 5 <= data.length; at += 5) {
      const name = this.names.get(data[at])
      if (name === undefined) unknown = true
      else values.push({ timeBootMs, name, value: data.readFloatLE(at + 1) })
    }
    if (unknown && now - this.asked >= ASK_EVERY_MS) {
      this.asked = now
      this.ask()
    }
    return values
  }
}
