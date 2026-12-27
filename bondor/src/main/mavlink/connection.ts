// =============================================================================
//  Bondor main-process MAVLink connection.
//
//  Transport-agnostic: owns the MAVLink 2 codec (node-mavlink), the GCS heartbeat,
//  and the command senders, and pipes bytes through a pluggable MavlinkLink
//  (TCP, UDP or serial/USB). Decoded messages are handed up as generic { name, id,
//  fields } objects so the renderer needs no MAVLink codec.
// =============================================================================

import { WireLog } from './wireLog'
import { PackedNames, TUNNEL } from './packedNames'
import { Writable } from 'node:stream'
import {
  MavLinkPacketSplitter,
  MavLinkPacketParser,
  MavLinkProtocolV2,
  send
} from 'node-mavlink'
import { minimal, common, ardupilotmega } from 'mavlink-mappings'
import {
  MAV_CMD,
  GCS_SYSTEM_ID,
  GCS_COMPONENT_ID,
  TARGET_SYSTEM_ID,
  TARGET_COMPONENT_ID,
  type ConnectOptions,
  type ConnectionStatus,
  type CommandLongArgs,
  type ManualControlArgs,
  type ParamSetArgs,
  type MavMessage
} from '../../shared/protocol'
import type { LinkStatus, MavlinkLink } from './link'
import { TcpLink } from './tcpLink'
import { UdpLink } from './udpLink'
import { SerialLink } from './serialLink'

const REGISTRY: Record<number, any> = {
  ...minimal.REGISTRY,
  ...common.REGISTRY,
  ...ardupilotmega.REGISTRY
}

// CRC-extra table for the packet splitter, derived from the SAME registry we decode
// with. This is not optional bookkeeping — MavLinkPacketSplitter validates every frame's
// CRC against a magic-number table and SILENTLY DISCARDS any message whose id is missing
// from it (no error, no callback). node-mavlink bundles its own newer copy of
// mavlink-mappings, and upstream MAVLink removed the WIP messages 290/291 from `common`,
// so ESC_STATUS (291) had no magic number there and every per-thruster RPM packet was
// dropped before it reached the app — Bondor showed 0 rpm while the vehicle was
// reporting it correctly. Deriving the table from REGISTRY means the validator and the
// decoder can never disagree again. Do not remove.
const MAGIC_NUMBERS: Record<number, number> = Object.fromEntries(
  Object.values(REGISTRY).map((c: any) => [c.MSG_ID, c.MAGIC_NUMBER])
)

type MessageCb = (m: MavMessage) => void
type StatusCb = (s: ConnectionStatus) => void

export class MavlinkConnection {
  private link: MavlinkLink | null = null
  private protocol = new MavLinkProtocolV2(GCS_SYSTEM_ID, GCS_COMPONENT_ID)
  private splitter: MavLinkPacketSplitter | null = null
  private parser: MavLinkPacketParser | null = null
  private hbTimer: NodeJS.Timeout | null = null
  // Kept across a reconnect: the epoch tells a rebooted board from the same one.
  private packed = new PackedNames(() => this.sendCommandLong({
    command: 511 /* SET_MESSAGE_INTERVAL */, params: [TUNNEL, 1e6], session: this.session }))
  private onMessage: MessageCb
  private onStatus: StatusCb
  private status: ConnectionStatus = { connected: false }
  // A retired transport may still emit close/error/data after its successor opens.
  // Bind every asynchronous callback to the connection that created it.
  private session = 0
  private retry?: NodeJS.Timeout
  private retryMs = 500
  private lastMotor?: { index: number; until: number }
  private lastStick?: number
  private traceSequence = 0
  private traceStamp?: number
  private traceDelta?: number
  // The raw wire on disk: begun by the first frame of a connection, kept through a redial, ended by disconnect.
  private wire: WireLog | null = null
  private wireError?: string

  // A Writable that forwards serialised MAVLink frames to the active link.
  private txStream = new Writable({
    write: (chunk: Buffer, _enc, cb) => {
      this.link?.write(chunk)
      this.wire?.add(chunk)
      cb()
    }
  })

  constructor(onMessage: MessageCb, onStatus: StatusCb, private readonly openWire?: () => WireLog) {
    this.onMessage = onMessage
    this.onStatus = onStatus
  }

  getStatus(): ConnectionStatus {
    return this.status
  }

  private setStatus(s: ConnectionStatus): void {
    this.status = { ...s, session: this.session, recording: this.wire?.path, recordingError: this.wireError }
    this.onStatus(this.status)
  }

  connect(opts: ConnectOptions): void {
    this.disconnect()
    this.retryMs = 500
    this.open(opts)
  }

  private open(opts: ConnectOptions): void {
    const session = this.session

    this.traceSequence = 0
    this.traceStamp = this.traceDelta = undefined
    // Fresh inbound pipeline per connection.
    this.splitter = new MavLinkPacketSplitter({}, { magicNumbers: MAGIC_NUMBERS })
    this.parser = new MavLinkPacketParser()
    this.splitter.pipe(this.parser)
    const splitter = this.splitter
    this.parser.on('data', (packet: any) => {
      if (session !== this.session) return
      this.record(packet.buffer)
      this.handlePacket(packet)
    })

    const cb = {
      onData: (buf: Buffer) => {
        if (session === this.session) splitter.write(buf)
      },
      onStatus: (s: LinkStatus) => {
        if (session !== this.session) return
        if (!s.connected && opts.kind === 'tcp') {
          this.retire()
          const delay = this.retryMs
          this.retryMs = Math.min(delay * 2, 5000)
          this.retry = setTimeout(() => {
            this.retry = undefined
            this.open(opts)
          }, delay)
          this.setStatus({ ...s, kind: 'tcp', waiting: 'Retrying in ' + delay / 1000 + ' s' })
          return
        }
        this.setStatus({ ...s, kind: opts.kind })
        if (s.connected) this.startHeartbeat()
        else this.stopHeartbeat()
      }
    }

    switch (opts.kind) {
      case 'tcp':
        this.setStatus({ connected: false, kind: 'tcp', waiting: 'Connecting to router...' })
        this.link = new TcpLink(opts, cb)
        break
      case 'udp':
        this.link = new UdpLink(opts, cb)
        break
      case 'serial':
        this.link = new SerialLink(opts, cb)
        break
      default:
        this.setStatus({
          connected: false,
          kind: opts.kind,
          error: 'MAVLink2Rest transport not implemented yet — use TCP, Direct UDP or USB.'
        })
    }
  }

  disconnect(): void {
    // Only release inputs that this session was actively driving. A passive
    // observer must never send a neutral over another pilot's commands.
    if (this.link instanceof TcpLink && this.link.fresh()) {
      const now = performance.now()
      if (this.lastMotor && now < this.lastMotor.until) {
        this.sendCommandLong({ command: MAV_CMD.DO_MOTOR_TEST, params: [this.lastMotor.index, 0, 0, 1], session: this.session })
      }
      if (this.lastStick !== undefined && now - this.lastStick < 500) {
        this.sendManualControl({ x: 0, y: 0, z: 500, r: 0, buttons: 0, session: this.session })
      }
    }
    this.retire()
    this.wire?.close()
    this.wire = null
    this.wireError = undefined
    this.setStatus({ connected: false })
  }

  private record(frame: Buffer): void {
    if (!this.wire && !this.wireError && this.openWire) {
      try {
        this.wire = this.openWire()
      } catch (e) {
        this.wireError = 'not recorded: ' + (e as Error).message
      }
      this.setStatus(this.status)
    }
    if (this.wire && !this.wire.add(frame)) {
      this.wire = null
      this.wireError = 'the recording ended: the disk took no more'
      this.setStatus(this.status)
    }
  }

  private retire(): void {
    if (this.retry) clearTimeout(this.retry)
    this.retry = undefined
    ++this.session
    this.lastMotor = this.lastStick = undefined
    this.stopHeartbeat()
    const retired = this.link
    this.link = null
    retired?.close()
    this.splitter?.destroy()
    this.parser?.destroy()
    this.splitter = null
    this.parser = null
  }

  private handlePacket(packet: any): void {
    // This console commands one fixed SROT vehicle. Router echoes and other MAVLink
    // peers must never replace its armed state, parameters, or sensor evidence.
    if (packet.header.sysid !== TARGET_SYSTEM_ID || packet.header.compid !== TARGET_COMPONENT_ID) return
    const clazz = REGISTRY[packet.header.msgid]
    if (!clazz) return
    let data: any
    try {
      data = packet.protocol.data(packet.payload, clazz)
    } catch {
      return
    }
    const fields: Record<string, number | string | number[]> = {}
    for (const f of clazz.FIELDS) {
      const v = data[f.name]
      fields[f.name] = typeof v === 'bigint' ? Number(v) : v
    }
    if (clazz.MSG_NAME === 'HEARTBEAT' && this.link instanceof TcpLink) {
      this.link.boardHeartbeat()
      this.retryMs = 500
    }
    if (clazz.MSG_NAME === 'COMMAND_ACK') {
      // MAVLink 2 extensions identify the command recipient. Zero is the legacy /
      // broadcast form and cannot prove ownership; nonzero foreign targets are refused.
      if (Number(fields.targetSystem) && Number(fields.targetSystem) !== GCS_SYSTEM_ID) return
      if (Number(fields.targetComponent) && Number(fields.targetComponent) !== GCS_COMPONENT_ID) return
    }
    if (clazz.MSG_ID === TUNNEL) {
      for (const value of this.packed.read(Number(fields.payloadType), fields.payload as number[],
        Number(fields.payloadLength), Date.now())) {
        this.onMessage({
          id: 251, name: 'NAMED_VALUE_FLOAT', fields: { ...value }, ts: Date.now(),
          wireSeq: packet.header.seq, sourceSystem: packet.header.sysid,
          sourceComponent: packet.header.compid, session: this.session
        })
      }
      return
    }
    // Count before IPC so a recorder gap can be compared with what the
    // decoder actually observed, independently of renderer scheduling.
    const trace = clazz.MSG_NAME === 'DEBUG_FLOAT_ARRAY' && fields.arrayId === 21315 &&
      fields.name === 'CTRL_TRACE' && Number.isSafeInteger(fields.timeUsec) && Number(fields.timeUsec) > 0
    if (trace && fields.timeUsec !== this.traceStamp) {
      const stamp = Number(fields.timeUsec)
      this.traceDelta = this.traceStamp === undefined ? undefined : stamp - this.traceStamp
      this.traceStamp = stamp
      this.traceSequence++
    }
    this.onMessage({
      id: clazz.MSG_ID, name: clazz.MSG_NAME, fields, ts: Date.now(), wireSeq: packet.header.seq,
      ...(trace ? { mainTraceSeq: this.traceSequence, mainTraceDeltaUs: this.traceDelta } : {}),
      sourceSystem: packet.header.sysid, sourceComponent: packet.header.compid,
      session: this.session
    })
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    const beat = (): void => {
      const hb = new minimal.Heartbeat()
      hb.type = minimal.MavType.GCS
      hb.autopilot = minimal.MavAutopilot.INVALID
      hb.baseMode = 0 as minimal.MavModeFlag
      hb.customMode = 0
      hb.systemStatus = minimal.MavState.ACTIVE
      hb.mavlinkVersion = 3
      this.tx(hb)
    }
    beat()
    this.hbTimer = setInterval(beat, 1000)
  }

  private stopHeartbeat(): void {
    if (this.hbTimer) {
      clearInterval(this.hbTimer)
      this.hbTimer = null
    }
  }

  private tx(msg: any): void {
    if (!this.link) return
    send(this.txStream, msg, this.protocol).catch(() => {
      /* drop on transient link error */
    })
  }

  private canCommand(session?: number, disarm = false): boolean {
    if (this.link instanceof TcpLink) {
      return this.status.connected && session === this.session && (disarm || this.link.fresh())
    }
    return session === undefined || session === this.session
  }

  sendCommandLong(args: CommandLongArgs): void {
    // The renderer permits an explicit Disarm even before the next heartbeat.
    const disarm = args.command === MAV_CMD.COMPONENT_ARM_DISARM && args.params?.[0] === 0
    if (!this.canCommand(args.session, disarm)) return
    const p = args.params ?? []
    if (args.command === MAV_CMD.DO_MOTOR_TEST) {
      this.lastMotor = p[2] ? { index: p[0], until: performance.now() + 1000 } : undefined
    }
    const c = new common.CommandLong()
    c.targetSystem = args.targetSystem ?? TARGET_SYSTEM_ID
    c.targetComponent = args.targetComponent ?? TARGET_COMPONENT_ID
    c.command = args.command
    c.confirmation = 0
    c.param1 = p[0] ?? 0
    c.param2 = p[1] ?? 0
    c.param3 = p[2] ?? 0
    c.param4 = p[3] ?? 0
    c.param5 = p[4] ?? 0
    c.param6 = p[5] ?? 0
    c.param7 = p[6] ?? 0
    this.tx(c)
  }

  sendManualControl(a: ManualControlArgs): void {
    if (!this.canCommand(a.session)) return
    const neutral = a.x === 0 && a.y === 0 && a.z === 500 && a.r === 0 && a.buttons === 0
    this.lastStick = neutral ? undefined : performance.now()
    const mc = new common.ManualControl()
    mc.target = TARGET_SYSTEM_ID
    mc.x = Math.round(a.x)
    mc.y = Math.round(a.y)
    mc.z = Math.round(a.z)
    mc.r = Math.round(a.r)
    mc.buttons = a.buttons & 0xffff
    this.tx(mc)
  }

  sendParamSet(a: ParamSetArgs): void {
    if (!this.canCommand(a.session)) return
    const ps = new common.ParamSet()
    ps.targetSystem = TARGET_SYSTEM_ID
    ps.targetComponent = TARGET_COMPONENT_ID
    ps.paramId = a.id
    ps.paramValue = a.value
    ps.paramType = a.type ?? common.MavParamType.REAL32
    this.tx(ps)
  }

  requestParamList(): void {
    const rl = new common.ParamRequestList()
    rl.targetSystem = TARGET_SYSTEM_ID
    rl.targetComponent = TARGET_COMPONENT_ID
    this.tx(rl)
  }

  requestParamRead(id: string): void {
    const rr = new common.ParamRequestRead()
    rr.targetSystem = TARGET_SYSTEM_ID
    rr.targetComponent = TARGET_COMPONENT_ID
    rr.paramId = id
    rr.paramIndex = -1
    this.tx(rr)
  }

  requestParamReadIndex(index: number): void {
    const rr = new common.ParamRequestRead()
    rr.targetSystem = TARGET_SYSTEM_ID
    rr.targetComponent = TARGET_COMPONENT_ID
    rr.paramId = ''
    rr.paramIndex = index
    this.tx(rr)
  }
}
