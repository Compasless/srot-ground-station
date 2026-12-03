// =============================================================================
//  Window lifetime. The MAVLink heartbeat is sent by the main process, so it
//  keeps telling the vehicle "an operator is here" even when the window that
//  operator watches has crashed, hung or closed. A heartbeat must not outlive
//  the operator's view: any of those ends the connection, which stops the
//  heartbeat and lets the vehicle's own link-loss failsafe decide. Reconnecting
//  is one button once the window is back.
// =============================================================================

export interface Disconnectable {
  disconnect(): void
}

interface Emitter {
  on(event: string, listener: (...args: any[]) => void): unknown
}

export function bindWindowLifetime(win: Emitter & { webContents: Emitter }, conn: Disconnectable): void {
  const release = (): void => conn.disconnect()
  win.on('closed', release)
  win.on('unresponsive', release)
  win.webContents.on('render-process-gone', release)
}
