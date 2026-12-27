// =============================================================================
//  Bondor shared protocol — types/constants used by BOTH the main (IO) process
//  and the renderer (UI). Pure TypeScript (no node/DOM deps) so it bundles into
//  either side. Mirrors the SROT firmware contract (see JETSON_COMMS.md).
// =============================================================================

// Bondor identifies as a GCS.
export const GCS_SYSTEM_ID = 255
export const GCS_COMPONENT_ID = 190
// Arati identifies as the onboard computer. Hengla revision 19 watches this
// identity for AUTO and companion-owned pilot control while Bondor stays independent.
export const COMPANION_COMPONENT_ID = 191
// FS_GCS_* wildcard. The firmware's matchesCompanion() treats a 0 field as "any", so
// FS_GCS_COMPID = 0 lets Bondor's heartbeat satisfy the companion failsafe -- the
// documented escape hatch for bench work. See BENCH MODE in DiveView.
export const FS_GCS_WILDCARD = 0
// The SROT vehicle.
export const TARGET_SYSTEM_ID = 1
export const TARGET_COMPONENT_ID = 1

// BARO_HEALT is the truncated NAMED_VALUE_FLOAT name for the firmware fault code.
export function barometerFault(code: number | undefined, initCode?: number): string | undefined {
  switch (code) {
    case undefined:
    case 0:
      return undefined
    case 1:
      return 'Jitter'
    case 2:
      return 'Read failures'
    case 3:
      switch (initCode) {
        case 1: return 'Awaiting pressure'
        case 2: return 'Reset I²C error'
        case 3: return 'Calibration PROM I²C error'
        case 4: return 'Calibration PROM short read'
        case 5: return 'Calibration PROM invalid'
        case 6: return 'No valid pressure'
        default: return 'Initialization failed'
      }
    default:
      return 'Unknown health code'
  }
}

// Flight modes (HEARTBEAT.custom_mode / DO_SET_MODE param2).
export enum FlightMode {
  STABILIZE = 0,
  ACRO = 1,
  DEPTH_HOLD = 2,
  SURFACE = 9,
  MANUAL = 19,
  MOTOR_DETECT = 20,
  AUTOTUNE = 21,
  MOTOR_TUNE = 22,
  AUTO = 23
}

export const FLIGHT_MODE_LABELS: Record<number, string> = {
  [FlightMode.STABILIZE]: 'Stabilize',
  [FlightMode.ACRO]: 'Acro',
  [FlightMode.DEPTH_HOLD]: 'Depth Hold',
  [FlightMode.SURFACE]: 'Surface',
  [FlightMode.MANUAL]: 'Manual',
  [FlightMode.MOTOR_DETECT]: 'Motor Detect',
  [FlightMode.AUTOTUNE]: 'Autotune',
  [FlightMode.MOTOR_TUNE]: 'Motor Tune',
  [FlightMode.AUTO]: 'Auto'
}

// SROT_MOVE wire types (COMMAND_LONG 31000, param1).
export enum MoveType {
  FORWARD = 0,
  BACK = 1,
  STRAFE_LEFT = 2,
  STRAFE_RIGHT = 3,
  TURN = 4,
  DIVE = 5,
  STOP = 6,
  HOLD = 7,
  STYLE = 8,
  ARC = 9,
  DIST = 10
}

// The firmware behavior revision Arati requires before arming.
// Keep this in sync with arati_control/fc/srot_protocol.py.
export const FW_BEHAVIOUR_REV_REQUIRED = 20

// MAVLink command IDs Bondor sends.
export const MAV_CMD = {
  COMPONENT_ARM_DISARM: 400,
  DO_SET_MODE: 176,
  DO_MOTOR_TEST: 209,
  PREFLIGHT_CALIBRATION: 241,
  DO_START_MAG_CAL: 42424,
  ACCELCAL_VEHICLE_POS: 42429,
  PREFLIGHT_STORAGE: 245,
  DO_SET_SERVO: 183,
  PREFLIGHT_REBOOT_SHUTDOWN: 246,
  REQUEST_MESSAGE: 512,
  USER_1: 31010,
  USER_2: 31011,
  USER_3: 31012,
  USER_4: 31013,
  USER_5: 31014,
  SROT_MOVE: 31000
} as const

// MAV_RESULT (COMMAND_ACK.result).
export enum MavResult {
  ACCEPTED = 0,
  TEMPORARILY_REJECTED = 1,
  DENIED = 2,
  UNSUPPORTED = 3,
  FAILED = 4,
  IN_PROGRESS = 5,
  CANCELLED = 6
}

// SROT_MOVE failure details in COMMAND_ACK.result_param2.
export enum MoveFailureDetail {
  TIMED_OUT = 1,
  NOT_STARTED = 2,
  VELOCITY_LOST = 3
}

// A SROT_MOVE request may carry a token in param6 (srot-control-board#119). Its
// ACKs then return result_param2 = (token << 8) | detail. Bondor sends no token,
// but it shows the move ACKs of every requester on the link, so the detail has
// to be read from under one.
export const MOVE_ACK_DETAIL_MASK = 0xff
export const MOVE_ACK_TOKEN_SHIFT = 8

export function moveAckDetail(resultParam2: number): number {
  return resultParam2 > 0 ? resultParam2 & MOVE_ACK_DETAIL_MASK : 0
}

// 0 when the ACK names no request.
export function moveAckToken(resultParam2: number): number {
  return resultParam2 > 0 ? resultParam2 >>> MOVE_ACK_TOKEN_SHIFT : 0
}

const MOVE_RESULT_LABEL: Partial<Record<number, string>> = {
  [MavResult.ACCEPTED]: 'DONE',
  [MavResult.IN_PROGRESS]: 'IN PROGRESS',
  [MavResult.DENIED]: 'DENIED',
  [MavResult.FAILED]: 'FAILED',
  [MavResult.CANCELLED]: 'CANCELLED',
  [MavResult.TEMPORARILY_REJECTED]: 'REJECTED',
  [MavResult.UNSUPPORTED]: 'UNSUPPORTED'
}

const MOVE_FAILURE_LABEL: Partial<Record<number, string>> = {
  [MoveFailureDetail.TIMED_OUT]: 'TIMED OUT',
  [MoveFailureDetail.NOT_STARTED]: 'DID NOT START'
}

// What the operator reads for one SROT_MOVE ACK: the failure reason when the
// board gave one, else the result.
export function moveAckLabel(ack: { result: number; resultParam2: number }): string {
  const reason = ack.result === MavResult.FAILED
    ? MOVE_FAILURE_LABEL[moveAckDetail(ack.resultParam2)] : undefined
  return reason ?? MOVE_RESULT_LABEL[ack.result] ?? String(ack.result)
}

// ---- IPC payloads -----------------------------------------------------------

// ---- PCA9685 payload channels -------------------------------------------------
// Mirrors the firmware's include/config.h. ROLE is the AUTHORITY (what the board
// will actually drive); FUNCTION is the IDENTITY (what duburi_ws calls it). They are
// orthogonal: setting a FUNCTION never makes a channel fireable.
//
// ⚠ APPEND-ONLY. Hand-mirrored in three repos -- firmware include/config.h
// (canonical), duburi_ws fc/srot_protocol.py, and here. Inserting a value silently
// renames every payload after it. duburi_ws's test_srot_protocol_drift referees all
// three, including this file.
export const SERVO_ROLES = [
  { value: 0, label: 'Off' },
  { value: 1, label: 'Servo (PWM)' },
  { value: 2, label: 'Switch (on/off)' }
] as const

// `name` is the firmware's own suffix (SROT_SERVO_FUNC_<name>) and is what makes
// this a checkable mirror rather than a coincidence of numbers -- duburi_ws's drift
// test greps for `NAME: value` here. `label` is only what the operator reads.
export const SERVO_FUNCTIONS = [
  { value: 0, name: 'NONE', label: 'Unassigned' },
  { value: 1, name: 'TORPEDO', label: 'Torpedo' },
  { value: 2, name: 'DROPPER', label: 'Dropper' },
  { value: 3, name: 'GRIPPER', label: 'Gripper' },
  { value: 4, name: 'LIGHT', label: 'Light' },
  { value: 5, name: 'CAMERA', label: 'Camera' },
  { value: 6, name: 'AUX', label: 'Aux' }
] as const

export const DIRECT_USB_BAUD = 115_200

export const TCP_HOST = '10.42.0.2'
export const TCP_PORT = 5760

export interface ConnectOptions {
  kind: 'tcp' | 'udp' | 'serial' | 'mavlink2rest'
  // TCP connects to host:port. UDP can bind locally and talk to the vehicle at host:port (or listen-only if host omitted)
  host?: string
  port?: number
  localPort?: number
  // serial (USB): COM/tty path + baud (direct and LoRa bridge default to 115200)
  path?: string
  baud?: number
  // mavlink2rest: base URL of the BlueOS MAVLink2Rest websocket/REST endpoint
  url?: string
}

export interface SerialPortInfo {
  path: string
  manufacturer?: string
  friendlyName?: string
}

// A decoded MAVLink message, normalised for the renderer. Generic so new message
// types (params, inspector, LoRa) need no per-message plumbing.
export interface MavMessage {
  id: number
  name: string
  fields: Record<string, number | string | number[]>
  ts: number // main process receive time, epoch ms
  wireSeq?: number // MAVLink packet sequence (wraps every 256 frames)
  mainTraceSeq?: number // distinct decoded CTRL_TRACE ticks in this connection
  mainTraceDeltaUs?: number // board time since previous distinct tick before IPC
  sourceSystem: number
  sourceComponent: number
  session: number // main-process connection generation, not a hardware identity
}

export interface CommandLongArgs {
  command: number
  session?: number // reject a delayed IPC command after its connection has retired
  params?: number[] // param1..param7 (missing → 0)
  targetSystem?: number
  targetComponent?: number
}

export interface ManualControlArgs {
  session?: number
  x: number // forward  −1000..1000
  y: number // lateral  −1000..1000
  z: number // throttle/heave 0..1000 (500 neutral)
  r: number // yaw      −1000..1000
  buttons: number // bitmask
}

export interface ParamSetArgs {
  id: string
  value: number
  session?: number // bind asynchronous imports to the connection reviewed by the operator
  // MAV_PARAM_TYPE (9 = REAL32); firmware treats all as float
  type?: number
}

export interface ConnectionStatus {
  connected: boolean
  session?: number // changes on every disconnect or redial
  kind?: ConnectOptions['kind']
  detail?: string
  error?: string
  // Transport is open but the vehicle has not said anything yet, with the reason.
  // `connected` alone cannot express this on UDP, where bind always succeeds --
  // see LinkStatus in main/mavlink/link.ts.
  waiting?: string
  // Another process already held our port when we connected. Persistent: arriving
  // data does not clear it. See LinkStatus in main/mavlink/link.ts.
  conflict?: string
  // Where the raw wire of this connection is written (main/mavlink/wireLog.ts), or why it is not.
  recording?: string
  recordingError?: string
}

// IPC channel names.
export const IPC = {
  CONNECT: 'bondor:connect',
  DISCONNECT: 'bondor:disconnect',
  SEND_COMMAND_LONG: 'bondor:sendCommandLong',
  SEND_MANUAL_CONTROL: 'bondor:sendManualControl',
  SEND_PARAM_SET: 'bondor:sendParamSet',
  REQUEST_PARAM_LIST: 'bondor:requestParamList',
  REQUEST_PARAM_READ: 'bondor:requestParamRead',
  REQUEST_PARAM_READ_INDEX: 'bondor:requestParamReadIndex',
  LIST_SERIAL_PORTS: 'bondor:listSerialPorts',
  GET_STATUS: 'bondor:getStatus',
  GET_SETTINGS: 'bondor:getSettings',
  SET_SETTINGS: 'bondor:setSettings',
  // events (main → renderer)
  EVT_MESSAGE: 'bondor:message',
  EVT_STATUS: 'bondor:status'
} as const
