// The raw wire on disk, from connect to disconnect, whatever the window does.
//
// The Analyze tab's recorder lives in the window: a reload, a crash or a quit takes it along, and those are the runs worth keeping
// (issue 14). This one lives in the main process and needs no button. Format: .tlog, as every MAVLink ground station reads it: eight
// bytes of microseconds since 1970, big endian, then the frame as it was on the wire. `mavlogdump.py FILE` or Arati's tools open it.
//
// The clock is the one at the start plus a monotonic one since: a laptop that sleeps or sets its clock does not bend the run.

import { closeSync, mkdirSync, openSync, readdirSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'

const KEEP_BYTES = 2_000_000_000        // the newest recordings, together; a dive of an hour is about 50 MB

export class WireLog {
  readonly path: string
  private fd: number | null
  private readonly epochUs = BigInt(Date.now()) * 1000n
  private readonly startNs = process.hrtime.bigint()

  // Throws when the folder cannot be written: the caller says so and flies without.
  constructor(folder: string, keepBytes = KEEP_BYTES) {
    mkdirSync(folder, { recursive: true })
    prune(folder, keepBytes)
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15)
    let n = 0, fd: number | null = null, path = ''
    while (fd === null) {
      path = join(folder, `bondor_${stamp}${n ? '_' + n : ''}.tlog`)
      try { fd = openSync(path, 'wx') } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || ++n > 99) throw e
      }
    }
    this.path = path
    this.fd = fd
  }

  // One whole frame. Written at once, so a crash a moment later loses nothing. A full disk ends the recording, never the link.
  add(frame: Buffer): boolean {
    if (this.fd === null) return false
    const head = Buffer.alloc(8)
    head.writeBigUInt64BE(this.epochUs + (process.hrtime.bigint() - this.startNs) / 1000n)
    try {
      writeSync(this.fd, Buffer.concat([head, frame]))
      return true
    } catch {
      this.close()
      return false
    }
  }

  close(): void {
    if (this.fd === null) return
    try { closeSync(this.fd) } catch { /* it is gone already */ }
    this.fd = null
  }
}

// The oldest of our own recordings go when all together are more than `keep`; a file with another name is somebody's and stays.
function prune(folder: string, keep: number): void {
  const ours = readdirSync(folder).filter((f) => /^bondor_\d{8}_\d{6}(_\d+)?\.tlog$/.test(f)).sort().reverse()
  let sum = 0
  for (const f of ours) {
    const path = join(folder, f)
    sum += statSync(path).size
    if (sum > keep) unlinkSync(path)
  }
}
