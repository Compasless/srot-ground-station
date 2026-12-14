// Electron must choose compositing before app.ready. Wayland GPU
// compositing stalled the Analyze view on the operator's Linux desktop.
export function configureGraphics(
  app: { disableHardwareAcceleration(): void },
  platform: string,
  env: NodeJS.ProcessEnv
): void {
  const wayland = platform === 'linux' &&
    (env.XDG_SESSION_TYPE === 'wayland' || !!env.WAYLAND_DISPLAY)
  if (env.BONDOR_GPU === '0' || (wayland && env.BONDOR_GPU !== '1')) {
    app.disableHardwareAcceleration()
  }
}
