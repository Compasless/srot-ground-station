const TORPEDO7 = [
  'Bow depth · CCW', 'Bow sway · CW', 'Stern sway · CCW', 'Stern depth · CW',
  'Stern axial · CCW', 'Starboard roll · CCW', 'Port roll · CW'
]

// FRAME_ACT reports the boot-selected allocation. FRAME_CLASS can await reboot.
export function knownThrusterFrame(frame: number | undefined): boolean {
  return frame !== undefined && Number.isInteger(frame) && frame >= 0 && frame <= 4
}

export function thrusterRoles(activeFrame: number | undefined): string[] {
  if (activeFrame === 4) return TORPEDO7
  const count = activeFrame === 1 ? 5 : activeFrame === 3 ? 7 : 8
  return Array.from({ length: count }, () => '')
}
