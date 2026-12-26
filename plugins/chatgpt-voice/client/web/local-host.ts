interface DesktopBridge {
  invoke?(command: string): Promise<unknown>;
}

let localHostId: string | undefined;
let asking = false;

/** Asks the desktop app which host runs on this computer. Slow, so ask before it is needed. */
export function findLocalHost(): void {
  const bridge = (globalThis as { paseoDesktop?: DesktopBridge }).paseoDesktop;
  if (localHostId || asking || !bridge?.invoke) return;
  asking = true;
  bridge
    .invoke("desktop_daemon_status")
    .then((status) => {
      const id = (status as { serverId?: unknown } | null)?.serverId;
      if (typeof id === "string" && id) localHostId = id;
      return undefined;
    })
    .catch(() => {}) // Without an answer the host counts as remote.
    .finally(() => {
      asking = false;
    });
}

/** True only in the desktop app, for the host on the same computer. */
export function isLocalHost(hostId: string): boolean {
  return localHostId === hostId;
}
