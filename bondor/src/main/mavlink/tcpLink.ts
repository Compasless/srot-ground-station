import { Socket } from 'node:net'
import { TCP_HOST, TCP_PORT, type ConnectOptions } from '../../shared/protocol'
import type { LinkCallbacks, MavlinkLink } from './link'

// One socket per codec/session. The owner retires both together on failure.
// TCP keepalive alone cannot tell a live router from a missing vehicle.
export class TcpLink implements MavlinkLink {
  private readonly socket = new Socket()
  private closed = false
  private online = false
  private readonly deadline: NodeJS.Timeout
  private lastHeartbeat?: number

  constructor(opts: ConnectOptions, private readonly cb: LinkCallbacks) {
    const host = opts.host?.trim() || TCP_HOST
    const port = opts.port ?? TCP_PORT
    this.deadline = setTimeout(() => this.fail(this.online ? 'No SROT heartbeat' : 'TCP connect timeout'), 3000)
    this.socket.setNoDelay(true)
    this.socket.setKeepAlive(true, 3000)
    this.socket.on('connect', () => {
      if (this.closed) return
      this.online = true
      this.deadline.refresh()
      cb.onStatus({ connected: true, detail: 'TCP ' + host + ':' + port })
    })
    this.socket.on('data', b => { if (!this.closed) cb.onData(b) })
    this.socket.on('error', err => this.fail(err.message))
    this.socket.on('end', () => this.fail('Router disconnected'))
    this.socket.on('close', () => this.fail('TCP closed'))
    try {
      this.socket.connect({ host, port })
    } catch (e) {
      // Let the owner install the link before publishing any failure.
      queueMicrotask(() => this.fail(String(e)))
    }
  }

  // Called only after CRC, system and component filtering in MavlinkConnection.
  boardHeartbeat(): void {
    if (this.closed) return
    this.lastHeartbeat = performance.now()
    this.deadline.refresh()
  }

  fresh(): boolean {
    return !this.closed && this.lastHeartbeat !== undefined && performance.now() - this.lastHeartbeat < 3000
  }

  write(buf: Buffer): void {
    // Never queue on a connecting socket or accumulate stale commands under backpressure.
    if (this.closed || !this.online || !this.socket.writable) return
    if (this.socket.writableNeedDrain) return this.fail('TCP send stalled')
    this.socket.write(buf)
  }

  private fail(error: string): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.deadline)
    this.socket.destroy()
    this.cb.onStatus({ connected: false, error })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.deadline)
    if (!this.online || this.socket.writableNeedDrain) {
      this.socket.destroy()
      return
    }
    // Flush the final neutral on an intentional handoff, then FIN. A peer
    // that never closes its half must not keep Bondor alive.
    const timer = setTimeout(() => this.socket.destroy(), 500)
    this.socket.once('close', () => clearTimeout(timer))
    this.socket.end()
  }
}
