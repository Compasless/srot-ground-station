// =============================================================================
//  Bondor telemetry store — subscribes to decoded MAVLink from the main process
//  and exposes a normalised vehicle state + command actions to the UI.
//
//  Performance: high-rate inspector data (per-message rate/fields) is kept in a
//  NON-reactive module registry (no React notify per message). Hot visuals read
//  a throttled snapshot (useThrottledTelemetry) so render rate is decoupled from
//  message rate — this is what keeps the UI from storming under fast streams.
// =============================================================================

import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { EscReadings } from './escReadings'
import { knownThrusterFrame, thrusterRoles } from '../metadata/thrusterFrames'
import {
  FlightMode,
  FLIGHT_MODE_LABELS,
  MAV_CMD,
  MavResult,
  MoveType,
  TARGET_SYSTEM_ID,
  TARGET_COMPONENT_ID,
  GCS_SYSTEM_ID,
  GCS_COMPONENT_ID,
  type ConnectionStatus,
  type ConnectOptions,
  type MavMessage
} from '../../../shared/protocol'

const MAV_MODE_FLAG_SAFETY_ARMED = 0x80
const MOVE_TOKEN_MAX = 0x7fffff
let lastMoveToken = Math.floor(Math.random() * MOVE_TOKEN_MAX)

export interface StatusLine {
  seq: number
  ts: number
  severity: number
  text: string
}

export interface ParamWriteResult {
  written: string[]
  /** Never acknowledged after every retry — the caller MUST surface these. */
  failed: string[]
  /** The connection changed; confirmed rows describe the retired session only. */
  cancelled?: boolean
}

export interface AckLine {
  seq: number
  ts: number
  command: number
  result: number
  progress: number
  resultParam2: number
}

/**
 * Outcome of a "Save to flash".
 *
 * `saved`    — the vehicle confirmed the NVS write completed.
 * `queued`   — the vehicle accepted the save and is waiting for disarm.
 * `failed`   — the vehicle reported the write did NOT happen (full/worn NVS).
 * `rejected` — the vehicle refused the request outright.
 * `assumed`  — request accepted, but this firmware (< behaviour rev 7) never confirms
 *              writes, so success cannot be distinguished from silence.
 * `no-reply` — nothing came back at all.
 *
 * Note `assumed` is a deliberately separate state from `saved`: reporting an unconfirmed
 * write as confirmed is the failure mode this whole path exists to avoid.
 */
export type SaveOutcome = {
  state: 'saved' | 'queued' | 'failed' | 'rejected' | 'assumed' | 'no-reply' | 'cancelled'
  detail?: string
}

// The write is deferred to the board's Core-0 update(), and over the LoRa bridge the
// reply shares an ~8/s uplink slot, so this is generous on purpose.
const SAVE_TIMEOUT_MS = 4000

// =============================================================================
//  BLACKBOX — flight recorder
//
//  MODULE SCOPE, deliberately. This used to live in AnalyzeView's component state, so
//  switching to the Dive tab UNMOUNTED the recorder: the interval was torn down, the rows
//  ref was garbage collected, and the flight you were recording no longer existed. You could
//  only record while staring at the graphs, which is the one moment you are not flying.
//
//  Living here it survives every tab change, and it is a plain module array rather than
//  zustand state so a 20 Hz push does not re-render the whole app.
// =============================================================================
export interface BlackboxEvent {
  t: number
  kind: 'mode' | 'arm' | 'status' | 'command'
  detail: string
  rxEpochMs: number
  boardUs?: number
}

const REC_HZ = 20
let recRows: Record<string, number>[] = []
let recEvents: BlackboxEvent[] = []
let recTimer: ReturnType<typeof setInterval> | null = null
let recT0 = 0
let lastStatus: MavMessage | undefined
let lastCountPaint = 0
let statusSequence = 0
let ackSequence = 0
let connectionEpoch = 0
const namedTimestamps = new Map<string, number>()
const NAMED_STALE_MS = 3000
// Hengla sendEscReplyRate rotates per-output diagnostics. With CTRL_TRACE
// off, ESC_TEMP arrived every 2.0 s (median), up to 3.1 s apart on 6b5b481.
// ESC_PRES and ESC_WARN travel separately and retain normal freshness.
const ESC_ROTATION = /^ESC_(?:ERPM|EDT|CRC|NONE|V|TEMP|STAT)[1-8]$/
const ESC_ROTATION_STALE_MS = 7000
const ESC_TEMP_NAME = /^ESC_TEMP[1-8]$/
function namedLifetime(name: string): number {
  if (name === 'FRAME_ACT') return 15000
  return ESC_ROTATION.test(name) ? ESC_ROTATION_STALE_MS : NAMED_STALE_MS
}
const liveScalarFields = ['roll', 'pitch', 'yaw', 'rollspeed', 'pitchspeed', 'yawspeed',
  'depth', 'battVolt', 'battVolt2', 'battCurr'] as const
type LiveScalar = typeof liveScalarFields[number]
const liveTimestamps = new Map<LiveScalar, number>()
let esc = new EscReadings()

function trackScalar(field: LiveScalar, value: number, stamp: number): number {
  if (Number.isFinite(value)) liveTimestamps.set(field, stamp)
  else liveTimestamps.delete(field)
  return Number.isFinite(value) ? value : NaN
}

// m.ts was stamped before IPC. UI polling or a long render must never
// determine event time. HEARTBEAT and STATUSTEXT normally lack a board clock.
export function blackboxEvent(kind: BlackboxEvent['kind'], detail: string, m?: MavMessage): void {
  const rxEpochMs = m?.ts ?? Date.now()
  if (!recTimer || rxEpochMs < recT0) return
  const f = m?.fields
  const us = f?.timeUsec ?? (typeof f?.timeBootMs === 'number' ? f.timeBootMs * 1000 : undefined)
  const boardUs = typeof us === 'number' && Number.isSafeInteger(us) && us >= 0 ? us : undefined
  recEvents.push({ t: (rxEpochMs - recT0) / 1000, kind, detail, rxEpochMs, boardUs })
}

/** One sample: fixed signals + every NAMED_VALUE_FLOAT + mode/armed. */
// Log received controller ticks directly. A delayed router packet can
// contain more than one tick between renderer timer callbacks.
const TRACE_ID = 21315
type Trace = {
  ts: number; us: number; data: number[]
  mainTraceSeq?: number; mainTraceDeltaUs?: number
}
let trace: Trace | undefined
function traceSample(out: Record<string, number>, live?: Trace): void {
  const d = live?.data ?? []
  out.boardUs = live?.us ?? NaN
  for (let i = 0; i < 8; ++i) out['dshot' + (i + 1)] = d[12] & (1 << i) ? d[i] : NaN
  const fields = ['targetRollRadS', 'targetPitchRadS', 'targetYawRadS', 'targetDepthM',
    'activeMask', 'traceSchema', 'gyroRollRadS', 'gyroPitchRadS', 'gyroYawRadS',
    'controlRollRad', 'controlPitchRad', 'controlYawRad', 'controlDepthM']
  fields.forEach((field, i) => { out[field] = d[8 + i] ?? NaN })
  const targets = ['targetRollRad', 'targetPitchRad', 'targetYawRad',
    'pidRoll', 'pidPitch', 'pidYaw', 'pidDepth']
  targets.forEach((field, i) => { out[field] = d[13] === 2 ? d[21 + i] : NaN })
}

function recSample(s: TelemetryState, sample?: Trace): Record<string, number> {
  const DEG = 180 / Math.PI
  const out: Record<string, number> = {
    t: ((sample?.ts ?? Date.now()) - recT0) / 1000,
    rxEpochMs: sample?.ts ?? NaN,
    rendererDelayMs: sample ? Date.now() - sample.ts : NaN,
    mainTraceSeq: sample?.mainTraceSeq ?? NaN,
    mainTraceDeltaUs: sample?.mainTraceDeltaUs ?? NaN,
    traceGapUs: sample && trace && sample.us - trace.us > 100000 ? sample.us - trace.us : NaN,
    traceMissingAfterDecode: sample?.mainTraceSeq !== undefined && trace?.mainTraceSeq !== undefined
      ? sample.mainTraceSeq - trace.mainTraceSeq - 1 : NaN,
    rpmMagnitudeOnly: s.magnitudeOnly,
    rollRadS: s.rollspeed, pitchRadS: s.pitchspeed, yawRadS: s.yawspeed,
    mode: s.mode,
    armed: s.armed ? 1 : 0,
    roll: s.roll * DEG,
    pitch: s.pitch * DEG,
    yaw: s.yaw * DEG,
    depth: s.depth,
    battV: s.battVolt,
    battV2: s.battVolt2,
    battA: s.battCurr
  }
  traceSample(out, sample)
  s.rpm.forEach((r, i) => (out[`rpm${i + 1}`] = r))
  // Every named value, so DEPTH_CMD/ERR/OUT, MIX_*, AT_*, YAW_REF etc. are all captured
  // without having to know in advance which one will matter.
  for (const [k, v] of Object.entries(s.named)) out[`nv:${k}`] = v
  return out
}

// Non-reactive inspector registry (updated every message, read on a timer).
export const inspector = {
  rates: {} as Record<string, number>,
  windows: {} as Record<string, { start: number; count: number }>,
  intervals: {} as Record<string, number>,
  hz: {} as Record<string, number>,
  fields: {} as Record<string, MavMessage['fields']>
}

function inspect(key: string, m: MavMessage): void {
  const previous = inspector.rates[key]
  const window = inspector.windows[key]
  const dt = previous === undefined ? undefined : m.ts - previous
  if (dt !== undefined) inspector.intervals[key] = dt
  if (!window || dt === undefined || dt < 0 || dt >= namedLifetime(key)) {
    delete inspector.hz[key]
    inspector.windows[key] = { start: m.ts, count: 0 }
  } else {
    // Average over elapsed time. Averaging reciprocal intervals turns the
    // second packet of a Bar30 retry pair into a fictitious high-rate stream.
    ++window.count
    const elapsed = m.ts - window.start
    if (elapsed >= 1000 || (elapsed >= 100 && inspector.hz[key] === undefined)) {
      inspector.hz[key] = window.count * 1000 / elapsed
      if (elapsed >= 1000) {
        window.start = m.ts
        window.count = 0
      }
    }
  }
  inspector.rates[key] = m.ts
  inspector.fields[key] = m.fields
}

// An outage produces no packet callback. Calculate age on each display refresh.
export function inspectorReading(key: string, now = Date.now()) {
  const stamp = inspector.rates[key]
  const ageMs = stamp === undefined ? undefined : now - stamp
  const stale = ageMs !== undefined && (ageMs < 0 || ageMs >= namedLifetime(key))
  const hz = inspector.hz[key]
  const label = ageMs === undefined ? 'No data' : stale ? 'Stale'
    : hz === undefined ? 'Waiting' : hz.toFixed(1) + ' Hz'
  return { label, stale, ageMs, intervalMs: inspector.intervals[key] }
}

export function temperatureHint(index: number): string {
  const name = 'ESC_TEMP' + (index + 1)
  const r = inspectorReading(name)
  if (r.ageMs === undefined) return name + ' has not arrived this session'
  return name + ' received ' + (r.ageMs / 1000).toFixed(1) + ' s ago' +
    (r.intervalMs === undefined ? '' : ', last interval ' + r.intervalMs + ' ms')
}

interface LastKnownTelemetry {
  attitude?: { roll: number; pitch: number; yaw: number; ts: number }
  depth?: { value: number; ts: number }
  water?: { value: number; ts: number }
  power?: { voltage: number; current: number; ts: number }
  aux?: { value: number; ts: number }
  leak?: { value: boolean; ts: number }
  radioTs?: number
  radio: Record<string, number>
}

interface TelemetryState {
  status: ConnectionStatus
  lastHeartbeatTs: number
  distanceCapTs: number
  moveTokenCapTs: number
  loraLastFrameTs: number
  sessionStartedAt: number
  lastKnown: LastKnownTelemetry
  armed: boolean
  mode: number
  roll: number
  pitch: number
  yaw: number
  rollspeed: number
  pitchspeed: number
  yawspeed: number
  depth: number
  battVolt: number // PM1
  battVolt2: number // PM2
  battCurr: number
  rpm: number[]
  magnitudeOnly: number
  named: Record<string, number>
  motorHealth?: { ts: number; ok: boolean }
  // SROT_FW_BEHAVIOUR_REV, from AUTOPILOT_VERSION.middlewareSwVersion. -1 = not read yet.
  //
  // This is the number that decides whether the vehicle brakes. duburi_ws removed its
  // host-side MOVE_STOP brake because rev 2 brakes on-board, and it refuses to arm below
  // rev 2 -- so a hull flashed with older firmware coasts on every stop and abort, with
  // nothing in any log to say why. The operator needs to see it BEFORE the vehicle goes
  // in the water, and Bondor is where they look. 0 means firmware older than 2026-08-01
  // (that build never populated the field), NOT "unknown" -- treat it as rev 1.
  fwBehaviourRev: number
  statusText: StatusLine[]
  acks: AckLine[]
  paramValues: Record<string, number>
  paramCount: number
  feedback: string
  edits: Record<string, EditResult>

  ingest: (m: MavMessage) => void
  setStatus: (s: ConnectionStatus) => void
  connect: (opts: ConnectOptions) => void
  disconnect: () => void
  arm: (armed: boolean) => void
  setMode: (mode: FlightMode) => void
  sendMove: (type: MoveType, primary: number, speed: number, aux: number, timeout: number, requireToken?: boolean) => number | undefined
  reboot: () => void
  requestParams: () => void
  setParam: (id: string, value: number) => void
  saveParams: () => Promise<SaveOutcome>

  // --- Blackbox flight recorder (survives tab changes) ---
  recording: boolean
  recCount: number
  startRecording: () => void
  stopRecording: () => void
  clearRecording: () => void
  /** CSV of every sample. Returns null when nothing was recorded. */
  recordingCsv: () => string | null
  /** CSV of mode changes, arm/disarm, statustexts and commands, timestamped to match. */
  recordingEventsCsv: () => string | null
  writeParams: (
    entries: Array<{ name: string; value: number }>,
    onProgress?: (done: number, total: number) => void
  ) => Promise<ParamWriteResult>
  sendCommand: (command: number, params?: number[]) => void
  sendServo: (channel1Based: number, us: number) => void
}

// AUTOPILOT_VERSION msgid, the payload of our MAV_CMD.REQUEST_MESSAGE probe.
const MSG_ID_AUTOPILOT_VERSION = 148

// --- module-level coalescing / guards (not reactive) ------------------------
let pendingParams: Record<string, number> = {}
let pendingParamCount = 0
let paramFlushTimer: ReturnType<typeof setTimeout> | null = null
let autoParamsRequestedAt: number | null = null
let autoVersionRequestedAt: number | null = null
let pm1ReportedById = false
// Param download gap-fill (for lossy links like LoRa): track which indices arrived so
// we can re-request the missing ones when the stream stalls.
const seenParamIdx = new Set<number>()
let lastParamTs = 0
let nextLoRaGapReadAt = 0
let loRaGapCursor = 0
// Latest PARAM_VALUE echo per name — the acknowledgement channel for writeParams().
const paramAckLatest: Record<string, number> = {}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// The value makes a round trip through a float32, so an exact compare would reject
// echoes that are in fact correct and retry forever.
function nearlyEqualNum(a: number, b: number): boolean {
  if (a === b) return true
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))
}

interface EditResult { state: 'pending' | 'verified' | 'failed'; detail: string }

export function boardFresh(s: TelemetryState, now = Date.now()): boolean {
  return s.status.connected && s.lastHeartbeatTs > 0 && now - s.lastHeartbeatTs < 3000 &&
    (!isLoRa(s) || loRaFresh(s, now))
}

// No composite "safe to arm" flag. These are separate, read-only observations.
export function poolHealth(s: TelemetryState, now = Date.now()) {
  const live = boardFresh(s, now)
  const n: Record<string, number> = live ? s.named : {}
  // LoRa has no KILL_FAULT field. The board raises KILL for an encoder fault as well as
  // a cut, and the bridge sends NaN while the power board is silent, so 0 there is clear.
  const hall = n.KILL === 1 ? 'CUT' : n.KILL_FAULT === 1 ? 'Encoder fault'
    : n.KILL === 0 && (n.KILL_FAULT === 0 || (isLoRa(s) && n.KILL_FAULT === undefined)) ? 'CLEAR' : 'Unknown'
  const identity = n.PIC_SCHEMA === 0 ? 'Unavailable'
    : n.PIC_SCHEMA === 1 && Number.isInteger(n.PIC_PROTO) && n.PIC_PROTO > 0
      ? 'Protocol ' + n.PIC_PROTO : 'Unknown'
  const outputs = live && s.motorHealth && now >= s.motorHealth.ts && now - s.motorHealth.ts < NAMED_STALE_MS
    ? s.motorHealth.ok ? 'Healthy' : 'Unhealthy' : 'Unknown'
  // ESC_PRES is cumulative since boot. Only RPM_VALID reports current validity.
  const count = knownThrusterFrame(n.FRAME_ACT) ? thrusterRoles(n.FRAME_ACT).length : 0
  const mask = n.RPM_VALID
  const known = count > 0 && Number.isInteger(mask) && mask >= 0 && mask <= 255
  const missing: string[] = []
  for (let i = 0; known && i < count; ++i) if (!(mask & (1 << i))) missing.push('M' + (i + 1))
  const flag = (v: number, yes: string, no: string) => v === 1 ? yes : v === 0 ? no : 'Unknown'
  const number = (v: number, suffix = '') => Number.isFinite(v) ? String(v) + suffix : 'Unknown'
  const warn = n.ESC_WARN
  const warnings = Number.isInteger(warn) && warn >= 0 && warn <= 255
    ? Array.from({ length: 8 }, (_, i) => warn & (1 << i) ? 'M' + (i + 1) : '').filter(Boolean).join(', ') ||
      (known && !missing.length ? 'None' : 'Unknown')
    : 'Unknown'
  return {
    live, hall, identity, outputs, warnings,
    encoder: flag(n.KILL_FAULT, 'Fault', 'No fault'),
    pack: live && Number.isFinite(s.battVolt2) ? s.battVolt2.toFixed(2) + ' V' : 'Unknown',
    valid: known ? (count - missing.length) + '/' + count : 'Unknown',
    missing: known ? missing.join(', ') || 'None' : 'Unknown',
    sample: flag(n.ICM_OK, 'Fresh', 'Stale'),
    control: flag(n.ICM_CTRL, 'Active', 'Unavailable'),
    reference: flag(n.ICM_REF, 'Available', 'Unavailable'),
    errors: number(n.ICM_IO), missed: number(n.ICM_MISS), losses: number(n.ICM_CTL_LO),
    samples: number(n.ICM_N), gap: Number.isFinite(n.ICM_GAP) ? n.ICM_GAP.toFixed(2) + ' ms' : 'Unknown'
  }
}

// Ground-station interlock for the direct pre-water link. This is not
// a pre-arm result. Hengla remains authoritative for the full checks.
export function armBlockReason(s: TelemetryState, now = Date.now()): string | undefined {
  if (!boardFresh(s, now)) return 'Arm blocked - waiting for a live heartbeat'
  const h = poolHealth(s, now)
  const reasons: string[] = []
  if (h.hall !== 'CLEAR') reasons.push('kill switch ' + h.hall)
  if (h.pack === 'Unknown') reasons.push('propulsion pack unknown')
  else if (s.paramValues.FS_BAT_ENABLE > 0 && s.battVolt2 < s.paramValues.FS_BAT_VOLTAGE)
    reasons.push('propulsion battery low')
  if (h.outputs === 'Unhealthy') reasons.push('motor outputs unhealthy')
  if (s.paramValues.LEAK_EN > 0 && s.named.LEAK === 1) reasons.push('leak detected')
  if (reasons.length && isLoRa(s)) reasons.push('verify on the direct link')
  return reasons.length ? 'Arm blocked - ' + reasons.join(', ') : undefined
}

// RPM validity is diagnostic. The board separately reports output health.
export function rpmWarning(s: TelemetryState, now = Date.now()): string | undefined {
  if (s.paramValues.DSHOT_BIDIR === 0 || !boardFresh(s, now)) return undefined
  const { missing } = poolHealth(s, now)
  if (missing === 'None') return undefined
  return missing === 'Unknown' ? 'RPM telemetry unknown' : 'Missing RPM - ' + missing
}

let actionId = 0
let lastBootMs = 0

function modeName(mode: number): string {
  return FLIGHT_MODE_LABELS[mode] ?? 'Mode ' + mode
}

function modeConfirmation(mode: number): string {
  return modeName(mode) + ' confirmed by board'
}

// Only a later board heartbeat can establish armed state or the selected mode.
// Other commands acknowledge admission. Do not infer physical completion.
function boardAction(command: number, params: number[] = []): void {
  const s = useTelemetry.getState()
  const disarm = command === MAV_CMD.COMPONENT_ARM_DISARM && params[0] === 0
  if (command === MAV_CMD.COMPONENT_ARM_DISARM && !disarm) {
    const blocked = armBlockReason(s)
    if (blocked) {
      useTelemetry.setState({ feedback: blocked })
      return
    }
  }
  const disarmedOnly = [241, 246, 42424, 42429].includes(command)
  if (!s.status.connected || (!disarm && !boardFresh(s)) || (disarmedOnly && s.armed)) {
    useTelemetry.setState({ feedback: disarmedOnly ? 'Requires a fresh disarmed heartbeat' : 'Waiting for board link' })
    return
  }
  const id = ++actionId
  const epoch = connectionEpoch
  const label = command === MAV_CMD.COMPONENT_ARM_DISARM ? (disarm ? 'Disarm' : 'Arm')
    : command === MAV_CMD.DO_SET_MODE ? 'Mode'
    : command === MAV_CMD.PREFLIGHT_REBOOT_SHUTDOWN ? 'Reboot'
    : command === MAV_CMD.DO_SET_SERVO ? 'Payload'
    : disarmedOnly ? 'Calibration' : 'Command ' + command
  const before = ackSequence
  const boot = lastBootMs
  const waiting = 'Waiting for ' + label.toLowerCase() + ' confirmation'
  useTelemetry.setState({ feedback: waiting })
  const finish = (feedback: string): void => {
    clearTimeout(timer)
    unsubscribe()
    if (epoch === connectionEpoch && id === actionId) useTelemetry.setState({ feedback })
  }
  const timer = setTimeout(() => finish(label + ' unconfirmed - check board state'), 5000)
  const unsubscribe = useTelemetry.subscribe((next, prev) => {
    if (epoch !== connectionEpoch || id !== actionId) return finish('')
    const ack = next.acks[next.acks.length - 1]
    if (next.acks !== prev.acks && ack?.seq > before && ack.command === command) {
      if (ack.result !== MavResult.ACCEPTED && ack.result !== MavResult.IN_PROGRESS)
        return finish(label + ' ' + (MavResult[ack.result] ?? 'rejected'))
      if (command !== MAV_CMD.DO_SET_MODE && command !== MAV_CMD.COMPONENT_ARM_DISARM &&
          command !== MAV_CMD.PREFLIGHT_REBOOT_SHUTDOWN)
        return finish(label + ' acknowledged - check vehicle feedback')
    }
    if (next.lastHeartbeatTs !== prev.lastHeartbeatTs || next.armed !== prev.armed || next.mode !== prev.mode) {
      if (command === MAV_CMD.COMPONENT_ARM_DISARM && next.armed === !disarm ||
          command === MAV_CMD.DO_SET_MODE && next.mode === params[1] ||
          command === MAV_CMD.PREFLIGHT_REBOOT_SHUTDOWN && boot > lastBootMs + 500)
        finish(command === MAV_CMD.DO_SET_MODE ? modeConfirmation(next.mode) : label + ' confirmed by board')
    }
  })
  void window.bondor.sendCommandLong({ command, params, session: s.status.session })
    .catch(() => finish(label + ' send failed'))
}

// A single edit is acknowledged by PARAM_VALUE and independently queried.
// An entry in a slow parameter download must never stand in for a later read.
function verifyEdit(id: string, value: number): void {
  if (id === 'SYS_PARAM_VER') {
    useTelemetry.setState({ feedback: 'SYS_PARAM_VER is read-only' })
    return
  }
  const s = useTelemetry.getState()
  if (!boardFresh(s) || !Number.isFinite(value) || !Number.isFinite(Math.fround(value)) ||
      (s.armed && (id === 'ATUNE_AXES' || /^MOT_[1-8]_DIRECTION$/.test(id)))) {
    useTelemetry.setState({ feedback: id + ' edit blocked - check link, value and arm state' })
    return
  }
  if (s.edits[id]?.state === 'pending') return
  const epoch = connectionEpoch
  function report(state: EditResult['state'], detail: string): void {
    if (epoch !== connectionEpoch) return
    useTelemetry.setState(current => ({
      edits: { ...current.edits, [id]: { state, detail } }, feedback: id + ' ' + detail
    }))
  }
  report('pending', 'waiting for read-back')
  let done = false
  const fail = (): void => {
    if (!done) report('failed', 'read-back unconfirmed')
    done = true
  }
  void window.bondor.sendParamSet({ id, value, session: s.status.session }).catch(fail)
  setTimeout(() => {
    if (done || epoch !== connectionEpoch) return
    const mark = paramSeq[id] ?? 0
    void window.bondor.requestParamRead(id).catch(fail)
    const deadline = Date.now() + (isLoRa(s) ? 4500 : 2000)
    const timer = setInterval(() => {
      if (done || epoch !== connectionEpoch) return clearInterval(timer)
      if (paramSeq[id] > mark) {
        const result = paramAckLatest[id]
        done = true
        const ok = Math.fround(result) === Math.fround(value)
        report(ok ? 'verified' : 'failed', ok ? 'verified' : 'board returned ' + result)
        clearInterval(timer)
      } else if (Date.now() >= deadline) {
        fail()
        clearInterval(timer)
      }
    }, 50)
  }, isLoRa(s) ? 600 : 200)
}

const paramSeq: Record<string, number> = Object.create(null)

export const useTelemetry = create<TelemetryState>((set, get) => ({
  status: { connected: false },
  lastHeartbeatTs: 0,
  distanceCapTs: 0,
  moveTokenCapTs: 0,
  loraLastFrameTs: 0,
  sessionStartedAt: 0,
  lastKnown: { radio: {} },
  armed: false,
  mode: FlightMode.MANUAL,
  roll: NaN,
  pitch: NaN,
  yaw: NaN,
  rollspeed: NaN,
  pitchspeed: NaN,
  yawspeed: NaN,
  depth: NaN,
  battVolt: NaN,
  battVolt2: NaN,
  battCurr: NaN,
  rpm: new Array(8).fill(NaN),
  magnitudeOnly: 0,
  named: {},
  fwBehaviourRev: -1,
  statusText: [],
  acks: [],
  paramValues: {},
  paramCount: 0, feedback: '', edits: {},

  ingest: (m) => {
    const state = get()
    if (!state.status.connected || m.session !== state.status.session) return
    if (m.sourceSystem !== TARGET_SYSTEM_ID || m.sourceComponent !== TARGET_COMPONENT_ID) return
    const f = m.fields as Record<string, any>
    if (m.name === 'COMMAND_ACK') {
      if (Number(f.targetSystem) && Number(f.targetSystem) !== GCS_SYSTEM_ID) return
      if (Number(f.targetComponent) && Number(f.targetComponent) !== GCS_COMPONENT_ID) return
    }
    switch (m.name) {
      case 'HEARTBEAT': {
        const armed = (Number(f.baseMode) & MAV_MODE_FLAG_SAFETY_ARMED) !== 0
        const mode = Number(f.customMode)
        if (state.lastHeartbeatTs && mode !== state.mode)
          blackboxEvent('mode', 'mode ' + state.mode + ' -> ' + mode, m)
        if (armed !== state.armed) blackboxEvent('arm', armed ? 'ARMED' : 'DISARMED', m)
        // A requested mode can appear for only one heartbeat before the
        // controller falls back. Never leave that acknowledgement on screen.
        const feedback = mode !== state.mode && state.feedback === modeConfirmation(state.mode)
          ? modeName(state.mode) + ' ended - board switched to ' + modeName(mode)
          : state.feedback
        set({ lastHeartbeatTs: m.ts, armed, mode, feedback })
        // Retry unanswered discovery on live heartbeats, including after renderer reload.
        if (get().paramCount === 0 && (autoParamsRequestedAt === null ||
            m.ts < autoParamsRequestedAt || m.ts - autoParamsRequestedAt >= 5000)) {
          autoParamsRequestedAt = m.ts
          get().requestParams()
        }
        if (get().fwBehaviourRev < 0 && (autoVersionRequestedAt === null ||
            m.ts < autoVersionRequestedAt || m.ts - autoVersionRequestedAt >= 5000)) {
          autoVersionRequestedAt = m.ts
          void window.bondor.sendCommandLong({ command: MAV_CMD.REQUEST_MESSAGE, params: [MSG_ID_AUTOPILOT_VERSION], session: m.session })
        }
        break
      }
      case 'AUTOPILOT_VERSION': {
        // middlewareSwVersion carries SROT_FW_BEHAVIOUR_REV -- the board has no
        // middleware, so the field was free. See the field comment on the store.
        set({ fwBehaviourRev: Number(f.middlewareSwVersion) })
        break
      }
      case 'DEBUG_FLOAT_ARRAY': {
        if (state.recording && m.ts >= recT0 && f.arrayId === TRACE_ID && f.name === 'CTRL_TRACE' &&
            Array.isArray(f.data) && ((f.data.length >= 21 && f.data[13] === 1) ||
              (f.data.length >= 28 && f.data[13] === 2)) &&
            Number.isSafeInteger(Number(f.timeUsec)) && Number(f.timeUsec) > 0 &&
            trace?.us !== Number(f.timeUsec) &&
            Number.isInteger(f.data[12]) && f.data[12] >= 0 && f.data[12] <= 255) {
          const tick = { ts: m.ts, us: Number(f.timeUsec), data: f.data,
            mainTraceSeq: m.mainTraceSeq, mainTraceDeltaUs: m.mainTraceDeltaUs }
          recRows.push(recSample(state, tick))
          trace = tick
        }
        break
      }
      case 'ATTITUDE': {
        if (Number.isFinite(f.timeBootMs)) lastBootMs = f.timeBootMs
        const roll = Number(f.roll)
        const pitch = Number(f.pitch)
        const yaw = Number(f.yaw)
        if (![roll, pitch, yaw].every(Number.isFinite)) break
        set({
          roll: trackScalar('roll', roll, m.ts),
          pitch: trackScalar('pitch', pitch, m.ts),
          yaw: trackScalar('yaw', yaw, m.ts),
          lastKnown: { ...state.lastKnown, attitude: { roll, pitch, yaw, ts: m.ts } },
          rollspeed: trackScalar('rollspeed', Number(f.rollspeed), m.ts),
          pitchspeed: trackScalar('pitchspeed', Number(f.pitchspeed), m.ts),
          yawspeed: trackScalar('yawspeed', Number(f.yawspeed), m.ts)
        })
        break
      }
      case 'VFR_HUD': {
        const depth = -Number(f.alt) // the wire uses negative altitude below the surface
        set({ depth: trackScalar('depth', depth, m.ts) })
        if (Number.isFinite(depth)) {
          set({ lastKnown: { ...state.lastKnown, depth: { value: depth, ts: m.ts } } })
        }
        break
      }
      case 'SYS_STATUS': {
        // Hengla clears MOTOR_OUTPUTS for several faults, including a missing
        // expected ESC. This aggregate bit alone cannot diagnose a Pico link.
        const bit = 0x8000
        const present = Number(f.onboardControlSensorsPresent)
        const enabled = Number(f.onboardControlSensorsEnabled)
        const health = Number(f.onboardControlSensorsHealth)
        set({ motorHealth: (present & enabled & bit) && Number.isInteger(health)
          ? { ts: m.ts, ok: !!(health & bit) } : undefined })
        // Legacy summary fallback is identified by firmware revision. Explicit ID wins.
        if (pm1ReportedById || state.fwBehaviourRev < 0 || state.fwBehaviourRev >= 18) break
        const rawVoltage = Number(f.voltageBattery)
        const rawCurrent = Number(f.currentBattery)
        const voltage = rawVoltage > 0 && rawVoltage < 65535 ? rawVoltage / 1000 : NaN
        const current = Number.isFinite(rawCurrent) && rawCurrent >= 0 ? rawCurrent / 100 : NaN
        set({ battVolt: trackScalar('battVolt', voltage, m.ts),
              battCurr: trackScalar('battCurr', current, m.ts) })
        if (Number.isFinite(voltage) && voltage > 0 && voltage < 65.535) {
          set({ lastKnown: { ...state.lastKnown, power: { voltage, current, ts: m.ts } } })
        }
        break
      }
      case 'BATTERY_STATUS': {
        // Coercing null or an empty string into zero would overwrite PM1.
        const id = f.id
        if (!Number.isInteger(id) || id < 0 || id > 255) return
        const v = Array.isArray(f.voltages) ? Number(f.voltages[0]) : NaN
        const value = v > 0 && v < 65535 ? v / 1000 : NaN
        if (id === 1) {
          set({ battVolt2: trackScalar('battVolt2', value, m.ts) })
          if (Number.isFinite(value)) {
            set({ lastKnown: { ...state.lastKnown, aux: { value, ts: m.ts } } })
          }
        } else if (id === 0) {
          pm1ReportedById = true
          const rawCurrent = Number(f.currentBattery)
          const current = Number.isFinite(rawCurrent) && rawCurrent >= 0 ? rawCurrent / 100 : NaN
          set({ battVolt: trackScalar('battVolt', value, m.ts), battCurr: trackScalar('battCurr', current, m.ts) })
          if (Number.isFinite(value)) {
            set({ lastKnown: { ...state.lastKnown, power: { voltage: value, current, ts: m.ts } } })
          }
        }
        break
      }
      case 'ESC_STATUS': {
        const rpm = esc.status(f.index, Array.isArray(f.rpm) ? f.rpm : [], f.timeUsec, m.ts, state.rpm)
        if (rpm) set({ rpm })
        break
      }
      case 'ESC_TELEMETRY_1_TO_4':
      case 'ESC_TELEMETRY_5_TO_8': {
        const base = m.name === 'ESC_TELEMETRY_1_TO_4' ? 0 : 4
        esc.bank(base, Array.isArray(f.rpm) ? f.rpm : [], Array.isArray(f.count) ? f.count : [], m.ts)
        break
      }
      case 'NAMED_VALUE_FLOAT': {
        const name = String(f.name).replace(/\0/g, '').trim()
        if (!name) break
        const value = Number(f.value)
        const named = { ...state.named, [name]: value }
        if (ESC_TEMP_NAME.test(name)) {
          if (!Number.isFinite(f.value)) return
          inspect(name, m)
        }
        namedTimestamps.set(name, m.ts)
        if (name === 'WTEMP' && (!Number.isFinite(value) || value <= -128)) delete named.WTEMP
        const legacyFrame = name === 'LORA_RX' && state.named.LORA_HZ === undefined &&
          value > 0 && value !== state.named.LORA_RX
        const newFrame = name === 'LORA_VALID' || legacyFrame
        if (name === 'LORA_VALID' && !(value & 128)) delete named.WTEMP
        const loraLastFrameTs = newFrame ? m.ts : state.loraLastFrameTs
        let lastKnown = state.lastKnown
        if (newFrame) {
          lastKnown = { ...lastKnown, radioTs: m.ts, radio: state.loraLastFrameTs ? lastKnown.radio : {} }
        }
        if (Number.isFinite(value)) {
          if (name === 'WTEMP' && value > -128) {
            lastKnown = { ...lastKnown, water: { value, ts: m.ts } }
          } else if (name === 'LEAK') {
            lastKnown = { ...lastKnown, leak: { value: value !== 0, ts: m.ts } }
          } else if ((name.startsWith('LORA_') || ['USB_RX', 'UP_TX', 'UL_RX', 'UL_DROP'].includes(name)) &&
                     ((state.loraLastFrameTs > 0 && m.ts - state.loraLastFrameTs < 500) || legacyFrame)) {
            // The bridge reports zero rate/quality during a gap. Keep the last received sample.
            if (!((name === 'LORA_HZ' || name === 'LORA_DLQ') && value === 0)) {
              lastKnown = { ...lastKnown, radio: { ...lastKnown.radio, [name]: value } }
            }
          }
        }
        const distanceCapTs = name === 'DIST_CAP' ? (value === 1 ? m.ts : 0) : state.distanceCapTs
        const moveTokenCapTs = name === 'MOVE_CAP'
          ? (Number.isInteger(value) && value > 0 && (value & 1) ? m.ts : 0)
          : state.moveTokenCapTs
        const readings = name === 'RPM_VALID' ? esc.commit(value, f.timeBootMs, m.ts) : undefined
        set({ named, loraLastFrameTs, lastKnown, distanceCapTs, moveTokenCapTs, ...readings })
        break
      }
      case 'STATUSTEXT': {
        const text = String(f.text).replace(/\0/g, '').trim()
        // Router duplicates share a MAVLink sequence. Equal text alone
        // is not a duplicate (successive motor tests can end identically).
        const duplicate = lastStatus && m.wireSeq !== undefined && m.wireSeq === lastStatus.wireSeq &&
          m.ts >= lastStatus.ts && m.ts - lastStatus.ts < 100 &&
          JSON.stringify(f) === JSON.stringify(lastStatus.fields)
        if (!duplicate) {
          lastStatus = m
          blackboxEvent('status', text, m)
        }
        set({ statusText: [...get().statusText.slice(-199), { seq: ++statusSequence, ts: m.ts, severity: Number(f.severity), text }] })
        break
      }
      case 'COMMAND_ACK': {
        set({
          acks: [
            ...get().acks.slice(-49),
            {
              seq: ++ackSequence, ts: m.ts, command: Number(f.command), result: Number(f.result),
              progress: Number(f.progress ?? 0), resultParam2: Number(f.resultParam2 ?? 0)
            }
          ]
        })
        break
      }
      case 'PARAM_VALUE': {
        const id = String(f.paramId).replace(/\0/g, '').trim()
        const idx = Number(f.paramIndex)
        if (Number.isFinite(idx) && idx >= 0 && idx < 65535) seenParamIdx.add(idx)
        lastParamTs = m.ts
        if (id) {
          pendingParams[id] = Number(f.paramValue)
          // The vehicle echoes PARAM_VALUE after every accepted PARAM_SET, which is the
          // only per-parameter acknowledgement the protocol gives us. An in-flight bulk
          // write watches this to know what landed and what needs resending.
          paramAckLatest[id] = Number(f.paramValue)
          paramSeq[id] = (paramSeq[id] ?? 0) + 1
          pendingParamCount = Number(f.paramCount) || pendingParamCount
          if (!paramFlushTimer) {
            paramFlushTimer = setTimeout(() => {
              paramFlushTimer = null
              set({
                paramValues: { ...get().paramValues, ...pendingParams },
                paramCount: pendingParamCount || get().paramCount
              })
              pendingParams = {}
            }, 80)
          }
        }
        break
      }
    }
    // Inspector registry — non-reactive (read on a timer by InspectorView).
    inspect(m.name === 'BATTERY_STATUS' ? 'BATTERY_STATUS[' + f.id + ']' : m.name, m)
  },

  setStatus: (s) => {
    const previous = get().status
    if (!s.connected || s.session !== previous.session) {
      ++connectionEpoch
      lastStatus = undefined
      lastBootMs = 0
      if (get().recording) get().stopRecording()
      namedTimestamps.clear()
      liveTimestamps.clear()
      esc = new EscReadings()
      autoParamsRequestedAt = null
      autoVersionRequestedAt = null
      pm1ReportedById = false
      if (paramFlushTimer) clearTimeout(paramFlushTimer)
      paramFlushTimer = null
      pendingParams = {}
      pendingParamCount = 0
      seenParamIdx.clear()
      lastParamTs = 0
      nextLoRaGapReadAt = 0
      loRaGapCursor = 0
      for (const name of Object.keys(paramAckLatest)) delete paramAckLatest[name]
      inspector.rates = {}
      inspector.windows = {}
      inspector.intervals = {}
      inspector.hz = {}
      inspector.fields = {}
      set({
        fwBehaviourRev: -1, lastHeartbeatTs: 0, loraLastFrameTs: 0, distanceCapTs: 0, moveTokenCapTs: 0,
        sessionStartedAt: Date.now(), armed: false,
        mode: FlightMode.MANUAL, roll: NaN, pitch: NaN, yaw: NaN,
        rollspeed: NaN, pitchspeed: NaN, yawspeed: NaN, depth: NaN,
        battVolt: NaN, battVolt2: NaN, battCurr: NaN, rpm: new Array(8).fill(NaN), magnitudeOnly: 0,
        named: {}, motorHealth: undefined, edits: {}, feedback: '', paramValues: {}, paramCount: 0, statusText: s.connected ? [] : get().statusText, acks: []
      })
    }
    set({ status: s })
  },
  connect: (opts) => void window.bondor.connect(opts),
  disconnect: () => void window.bondor.disconnect(),

  recording: false,
  recCount: 0,

  startRecording: () => {
    // CLEAR a stale timer, never early-return on one. `if (recTimer) return` meant a timer
    // orphaned by a hot reload (the module is replaced, the interval keeps running, nothing
    // owns it) made Record a SILENT no-op for the rest of the process lifetime -- the button
    // appeared to work and recorded nothing.
    if (recTimer) clearInterval(recTimer)
    recTimer = null
    recRows = []
    recEvents = []
    recT0 = Date.now()
    lastCountPaint = recT0
    trace = undefined
    set({ recording: true, recCount: 0 })
    recTimer = setInterval(() => {
      const s = get()
      // With no trace, retain the ordinary 20 Hz telemetry log. Never
      // repeat old controller targets to fill a gap.
      if (!trace || Date.now() - trace.ts >= 150) recRows.push(recSample(s))

      // Only the badge is reactive. Samples and events stay outside React.
      const now = Date.now()
      if (now - lastCountPaint >= 250) {
        lastCountPaint = now
        set({ recCount: recRows.length })
      }
    }, 1000 / REC_HZ)
  },

  stopRecording: () => {
    if (recTimer) clearInterval(recTimer)
    recTimer = null
    trace = undefined
    set({ recording: false, recCount: recRows.length })
  },

  clearRecording: () => {
    recRows = []
    recEvents = []
    set({ recCount: 0 })
  },

  recordingCsv: () => {
    if (!recRows.length) return null
    // Union of every key seen, not just the first row's: NAMED_VALUE_FLOATs appear over time
    // (AT_* only during an autotune, DEPTH_ERR only while the loop runs), so keying off row 0
    // would silently drop every signal that started late.
    const cols = new Set<string>()
    for (const r of recRows) for (const k of Object.keys(r)) cols.add(k)
    const keys = Array.from(cols)
    const lines = [keys.join(',')]
    for (const r of recRows) lines.push(keys.map((c) => Number.isFinite(r[c]) ? r[c] : '').join(','))
    return lines.join('\n')
  },

  recordingEventsCsv: () => {
    if (!recEvents.length) return null
    const esc = (v: string): string => `"${v.replace(/"/g, '""')}"`
    return ['t,kind,detail,rxEpochMs,boardUs', ...recEvents.map((e) =>
      [e.t.toFixed(3), e.kind, esc(e.detail), e.rxEpochMs, e.boardUs ?? ''].join(','))].join('\n')
  },

  arm: (armed) => {
    blackboxEvent('command', armed ? 'ARM' : 'DISARM')
    boardAction(MAV_CMD.COMPONENT_ARM_DISARM, [armed ? 1 : 0])
  },

  setMode: (mode) => {
    blackboxEvent('command', `DO_SET_MODE ${mode}`)
    boardAction(MAV_CMD.DO_SET_MODE, [1, mode])
  },

  sendMove: (type, primary, speed, aux, timeout, requireToken) => {
    const state = get()
    const now = Date.now()
    if (!boardFresh(state, now)) {
      set({feedback: 'Move blocked - waiting for live board telemetry'})
      return
    }
    if (type === MoveType.DIST) {
      if (!canSendDistance(state, now) || !validDistanceMove(primary, speed, aux, timeout)) return
    }
    const params = [type, primary, speed, aux, timeout]
    const capAge = now - state.moveTokenCapTs
    let token: number | undefined
    if (state.moveTokenCapTs > 0 && capAge >= 0 && capAge < 3000) {
      lastMoveToken = lastMoveToken % MOVE_TOKEN_MAX + 1
      token = lastMoveToken
      params.push(token)
    }
    if (requireToken && token === undefined) return
    blackboxEvent('command', `SROT_MOVE type=${type} primary=${primary} speed=${speed} aux=${aux} timeout=${timeout}`)
    void window.bondor.sendCommandLong({ command: MAV_CMD.SROT_MOVE, params, session: state.status.session })
    return token
  },

  reboot: () => boardAction(MAV_CMD.PREFLIGHT_REBOOT_SHUTDOWN, [1]),

  requestParams: () => {
    seenParamIdx.clear()
    lastParamTs = Date.now()
    set({ paramValues: {}, paramCount: 0 })
    void window.bondor.requestParamList()
  },

  setParam: verifyEdit,

  // Save to flash, and WAIT for the vehicle to say what happened.
  //
  // This deliberately does not treat the COMMAND_ACK as the answer. The firmware ACKs
  // PREFLIGHT_STORAGE as ACCEPTED the moment it parses it, then defers the real NVS write
  // to its Core-0 update() -- so the ACK means "request received", not "written". Reporting
  // it as saved is how a failed write on a full NVS could look successful and lose a tune.
  //
  // The write's true outcome arrives as a STATUSTEXT ("Params saved to flash" /
  // "SAVE FAILED - params NOT written"). We wait for the ACK to prove the request landed,
  // then for the STATUSTEXT to learn the result.
  saveParams: async () => {
    const epoch = connectionEpoch
    if (!boardFresh(get())) return { state: 'cancelled', detail: 'No live board heartbeat' }
    const ackFrom = ackSequence
    const textFrom = statusSequence
    void window.bondor.sendCommandLong({ command: MAV_CMD.PREFLIGHT_STORAGE, params: [1], session: get().status.session })

    const deadline = Date.now() + SAVE_TIMEOUT_MS
    let accepted = false
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 60))

      if (epoch !== connectionEpoch || !get().status.connected) {
        return { state: 'cancelled', detail: 'connection changed before save was confirmed' }
      }
      if (!accepted) {
        const ack = get()
          .acks.filter((a) => a.seq > ackFrom)
          .find((a) => a.command === MAV_CMD.PREFLIGHT_STORAGE)
        if (ack) {
          if (ack.result !== MavResult.ACCEPTED) {
            return { state: 'rejected', detail: `vehicle returned MAV_RESULT ${ack.result}` }
          }
          accepted = true
        }
      }

      let queued: string | undefined
      for (const line of get().statusText.filter((line) => line.seq > textFrom)) {
        if (/SAVE FAILED/i.test(line.text)) return { state: 'failed', detail: line.text }
        if (/params saved to flash/i.test(line.text)) return { state: 'saved' }
        if (/params save queued until disarmed/i.test(line.text)) queued = line.text
      }
      if (queued) return { state: 'queued', detail: queued }
    }

    // Firmware older than behaviour rev 7 only ever spoke up on FAILURE, so an accepted
    // request with no complaint is the best evidence of success it can give.
    return accepted
      ? { state: 'assumed', detail: 'accepted, but this firmware does not confirm writes — reload to check' }
      : { state: 'no-reply', detail: 'no acknowledgement from the vehicle' }
  },

  // Bulk parameter write with per-parameter acknowledgement and retry — the restore
  // half of Export/Import.
  //
  // Not a plain `entries.forEach(setParam)`: 200+ PARAM_SETs sent back-to-back overrun
  // the link (badly over LoRa), and PARAM_SET has no ACK of its own, so a dropped one
  // is invisible. A half-applied restore that reports success is the worst possible
  // outcome here, so every write is confirmed against the vehicle's PARAM_VALUE echo
  // and anything unconfirmed is resent.
  writeParams: async (entries, onProgress) => {
    const epoch = connectionEpoch
    const session = get().status.session
    const stillCurrent = (): boolean => epoch === connectionEpoch && boardFresh(get())
    const kind = get().status.kind
    // The LoRa bridge appears as `kind === 'serial'` — it IS a USB serial port — so link
    // kind alone cannot tell a direct board from a radio hop, and the old code paced the
    // radio as if it were USB. The air link carries ONE uplink packet per received downlink
    // slot (~8/s), so ~20 writes/s overran the bridge's queue and writes were silently
    // dropped. That is what "sometimes it saves and sometimes it doesn't" was.
    //
    // Detect the bridge by the named values only it emits (the ground station streams
    // LORA_RSSI/LORA_RX; a directly-connected board never sends either), so this needs no
    // protocol change. Then pace under the 8/s ceiling and let the existing PARAM_VALUE
    // confirm-and-retry do its job instead of being swamped.
    //
    // Three things matter about HOW this is evaluated, and all three were got wrong first
    // time round:
    //  1. It is re-read before every batch, not sampled once. The bridge's named values only
    //     start flowing after it decodes its first downlink frame, so importing before the
    //     vehicle is up — the ordinary pre-dive workflow — sampled an empty `named` and chose
    //     the fast profile for the whole import. That is precisely the overrun being fixed.
    //  2. "No telemetry at all yet" is treated as LoRa ONLY ON A SERIAL LINK. Point 1 above
    //     is the reason: the bridge IS a USB serial port, so a UDP link cannot be a LoRa hop
    //     however quiet it is. The clause used to be unconditional, which meant every fresh
    //     UDP connect -- the ordinary pre-dive workflow over BlueOS -- paced a ~230-param
    //     import at 4 per 1200 ms for no reason at all. Guessing wrong toward slow costs a
    //     minute; guessing wrong toward fast loses parameters, so the caution is kept exactly
    //     where it can still be a radio.
    //  3. A stale LORA_* from an earlier session in the same app run only ever over-paces a
    //     direct link, which is safe.
    const linkProfile = (): { perBatch: number; gap: number; settle: number } => {
      const n = get().named
      const lora =
        n.LORA_RSSI !== undefined ||
        n.LORA_RX !== undefined ||
        (kind === 'serial' && Object.keys(n).length === 0)
      if (lora) return { perBatch: 4, gap: 1200, settle: 2500 }
      return { perBatch: 8, gap: kind === 'serial' ? 400 : 700, settle: kind === 'serial' ? 900 : 1800 }
    }
    const MAX_PASSES = 4

    const target = new Map(entries.map((e) => [e.name, e.value]))
    const written = new Set<string>()
    const cancelled = (): ParamWriteResult => ({
      written: [...written], failed: [...target.keys()].filter((n) => !written.has(n)), cancelled: true
    })
    if (!stillCurrent()) return cancelled()
    let settleMs = linkProfile().settle

    for (let pass = 0; pass < MAX_PASSES && written.size < target.size; pass++) {
      const todo = [...target.entries()].filter(([n]) => !written.has(n))

      for (let i = 0; i < todo.length; ) {
        if (!stillCurrent()) return cancelled()
        const p = linkProfile()
        settleMs = p.settle
        for (const [name, value] of todo.slice(i, i + p.perBatch)) {
          delete paramAckLatest[name] // only accept an echo that arrives AFTER this send
          void window.bondor.sendParamSet({ id: name, value, session })
        }
        i += p.perBatch
        await sleep(p.gap)
        if (!stillCurrent()) return cancelled()
        // Harvest echoes that have already come back so progress tracks reality.
        for (const [name, value] of todo) {
          const ack = paramAckLatest[name]
          if (ack !== undefined && nearlyEqualNum(ack, value)) written.add(name)
        }
        onProgress?.(written.size, target.size)
      }

      // Let the last batch's echoes land before deciding what to retry.
      await sleep(settleMs)
      if (!stillCurrent()) return cancelled()
      for (const [name, value] of todo) {
        const ack = paramAckLatest[name]
        if (ack !== undefined && nearlyEqualNum(ack, value)) written.add(name)
      }
      onProgress?.(written.size, target.size)
    }

    // Fold everything confirmed into the store so the UI reflects the vehicle without
    // waiting for a full re-download.
    const confirmed: Record<string, number> = {}
    for (const n of written) confirmed[n] = paramAckLatest[n]
    if (!stillCurrent()) return cancelled()
    set({ paramValues: { ...get().paramValues, ...confirmed } })

    return {
      written: [...written],
      failed: [...target.keys()].filter((n) => !written.has(n))
    }
  },

  sendCommand: boardAction,

  sendServo: (channel1Based, us) =>
    boardAction(MAV_CMD.DO_SET_SERVO, [channel1Based, us])
}))

export function reportedPilotSource(now = Date.now()): string | undefined {
  const state = useTelemetry.getState()
  const stamp = namedTimestamps.get('PILOT_SRC')
  const source = state.named.PILOT_SRC
  if (!state.status.connected || stamp === undefined || now < stamp || now - stamp >= (isLoRa(state) ? 2000 : 1000) ||
      !Number.isInteger(source) || source < 0 || source > 65535 ||
      (isLoRa(state) && (now < state.loraLastFrameTs || !loRaFresh(state, now)))) return undefined
  return `${Math.floor(source / 256)}/${source % 256}`
}

export function isLoRa(state: Pick<TelemetryState, 'named'>): boolean {
  return state.named.LORA_HZ !== undefined || state.named.LORA_RX !== undefined ||
    state.named.LORA_VALID !== undefined
}

export function loRaFresh(state: Pick<TelemetryState, 'loraLastFrameTs'>, now = Date.now()): boolean {
  return state.loraLastFrameTs > 0 && now - state.loraLastFrameTs < 750
}

export function canSendDistance(s: TelemetryState, now: number): boolean {
  return s.status.connected && s.armed && s.mode === FlightMode.DEPTH_HOLD &&
    s.distanceCapTs > 0 && now >= s.distanceCapTs && now - s.distanceCapTs < 2000 &&
    s.lastHeartbeatTs > 0 && now >= s.lastHeartbeatTs && now - s.lastHeartbeatTs < 2000
}

export function validDistanceMove(distance: number, speed: number, axis: number, timeout: number): boolean {
  return [distance, speed, timeout].every(Number.isFinite) &&
    Math.abs(distance) > 0 && Math.abs(distance) <= 20 &&
    speed > 0 && speed <= 0.5 && (axis === 0 || axis === 1) &&
    timeout > 0 && timeout <= 300
}

export function loRaLinkStatus(connected: boolean, lastFrameTs: number, now: number):
  'offline' | 'waiting' | 'receiving' | 'delayed' | 'stale' {
  if (!connected) return 'offline'
  if (!lastFrameTs) return 'waiting'
  const age = now - lastFrameTs
  if (age >= 3000) return 'stale'
  if (age >= 1500) return 'delayed'
  return 'receiving'
}

export function useLinkClock(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(timer)
  }, [])
  return now
}

// The router keeps its UDP socket open when the vehicle disappears.
export function useBoardLive(): boolean {
  const now = useLinkClock()
  return useTelemetry(s => boardFresh(s, now))
}

// Throttled snapshots keep high-rate telemetry from driving every render.
export function useThrottledTelemetry(hz = 15): TelemetryState {
  const [snap, setSnap] = useState<TelemetryState>(() => useTelemetry.getState())
  useEffect(() => {
    const t = setInterval(() => setSnap(useTelemetry.getState()), 1000 / hz)
    return () => clearInterval(t)
  }, [hz])
  return snap
}

// Wire the main-process event streams into the store exactly once.
let wired = false
export function wireTelemetry(): void {
  if (wired) return
  wired = true
  window.bondor.onMessage((m) => useTelemetry.getState().ingest(m))
  let statusEvents = 0
  window.bondor.onStatus((s) => {
    ++statusEvents
    useTelemetry.getState().setStatus(s)
  })
  // Reload starts a fresh renderer, but the main-process link may already be open.
  // An event arriving while this snapshot is in flight always takes precedence.
  const beforeSnapshot = statusEvents
  void window.bondor.getStatus().then((s) => {
    if (statusEvents === beforeSnapshot) useTelemetry.getState().setStatus(s)
  }).catch(() => { /* no snapshot: keep the disconnected initial state */ })

  // Live measurements expire independently of a healthy heartbeat. Keep transport
  // diagnostics for link classification; loraLastFrameTs separately gates authority.
  setInterval(() => {
    const state = useTelemetry.getState()
    const now = Date.now()
    const expired = [...namedTimestamps].filter(([name, stamp]) =>
      !name.startsWith('LORA_') && !['USB_RX', 'UP_TX', 'UL_RX', 'UL_DROP'].includes(name) &&
      now - stamp >= namedLifetime(name))
    const updates: Partial<TelemetryState> = {}
    if (!boardFresh(state, now) && state.feedback === modeConfirmation(state.mode)) updates.feedback = ''
    if (expired.length) {
      const named = { ...state.named }
      for (const [name] of expired) {
        delete named[name]
        namedTimestamps.delete(name)
      }
      updates.named = named
    }
    for (const field of liveScalarFields) {
      const stamp = liveTimestamps.get(field)
      if (Number.isFinite(state[field]) && (stamp === undefined || now - stamp >= NAMED_STALE_MS)) {
        updates[field] = NaN
        liveTimestamps.delete(field)
      }
    }
    if (state.rpm.some((value, i) => Number.isFinite(value) && now - esc.stamps[i] >= NAMED_STALE_MS)) {
      updates.rpm = state.rpm.map((value, i) => now - esc.stamps[i] >= NAMED_STALE_MS ? NaN : value)
      updates.magnitudeOnly = state.magnitudeOnly & updates.rpm.reduce((mask, value, i) =>
        Number.isFinite(value) ? mask | (1 << i) : mask, 0)
    }
    if (Object.keys(updates).length) useTelemetry.setState(updates)
  }, 250)

  // Param download gap-filler: if the list request left gaps (dropped frames over a
  // lossy LoRa link) and the stream has stalled, re-request the missing indices. Self-
  // heals until every parameter has arrived.
  setInterval(() => {
    const s = useTelemetry.getState()
    if (!s.status.connected) return
    const count = s.paramCount
    if (count <= 0 || seenParamIdx.size >= count) return // idle or complete
    const now = Date.now()
    if (now - lastParamTs < 1200) return // the stream is still making progress
    if (isLoRa(s)) {
      // A burst of eight retries can fill the bridge before the next replies arrive.
      // Give each read time to complete and rotate past missing or unavailable indexes.
      if (!loRaFresh(s, now) || now < nextLoRaGapReadAt) return
      for (let offset = 0; offset < count; offset++) {
        const index = (loRaGapCursor + offset) % count
        if (seenParamIdx.has(index)) continue
        loRaGapCursor = (index + 1) % count
        nextLoRaGapReadAt = now + 2700
        void window.bondor.requestParamReadIndex(index)
        return
      }
      return
    }
    let sent = 0
    for (let i = 0; i < count && sent < 8; i++) {
      if (!seenParamIdx.has(i)) {
        void window.bondor.requestParamReadIndex(i)
        sent++
      }
    }
  }, 900)
}
