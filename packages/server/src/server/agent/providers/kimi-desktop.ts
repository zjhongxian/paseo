import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const instanceSchema = z.object({
  product: z.literal("kimi-code-desktop"),
  pid: z.number().int().positive(),
  host: z.enum(["127.0.0.1", "0.0.0.0", "localhost", "::", "::1"]),
  port: z.number().int().min(1).max(65535),
  started_at: z.number(),
});

export const kimiDesktopUnavailable =
  "Kimi CLI not found. Open Kimi Code Desktop (1.4 or later) on this Windows host and refresh providers, or install Kimi Code CLI.";

export class KimiDesktop {
  readonly #token: string;
  constructor(
    private readonly origin: string,
    token: string,
  ) {
    this.#token = token;
  }

  private async fetch(path: string, body?: unknown, timeout = 15000) {
    const response = await fetch(this.origin + "/api/v1/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: "Bearer " + this.#token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Kimi Code Desktop returned HTTP ${response.status} for ${path}`);
    }
    return response;
  }

  async probe() {
    const response = await this.fetch("kap.md", undefined, 1500);
    return (await response.text()).includes("Kimi Agent Protocol");
  }

  async request<T>(path: string, body?: unknown): Promise<T> {
    const result = await (await this.fetch(path, body)).json();
    if (result.code !== 0) throw new Error(`Kimi Code Desktop: ${result.msg} (${result.code})`);
    return result.data;
  }
}

// KAP publishes one record per process. Never send the local bearer token to a
// hostname from a record, or follow a redirect to another origin.
export async function discoverKimiDesktop(
  home = process.env.KIMI_CODE_HOME || join(homedir(), ".kimi-code"),
): Promise<KimiDesktop | null> {
  const dir = join(home, "server", "instances");
  const files = await readdir(dir).catch(() => []);
  const instances = await Promise.all(
    files
      .filter((file) => file.endsWith(".json"))
      .map(async (file) => {
        try {
          return instanceSchema.parse(JSON.parse(await readFile(join(dir, file), "utf8")));
        } catch {
          return null;
        }
      }),
  );
  const token = (await readFile(join(home, "server.token"), "utf8").catch(() => "")).trim();
  if (!token) return null;
  for (const instance of instances
    .filter((x) => x !== null)
    .sort((a, b) => b.started_at - a.started_at)) {
    try {
      process.kill(instance.pid, 0);
      const host = instance.host.includes(":") ? "[::1]" : "127.0.0.1";
      const desktop = new KimiDesktop(`http://${host}:${instance.port}`, token);
      if (await desktop.probe()) return desktop;
    } catch {
      // A crashed or recently updated desktop can leave stale instance files.
    }
  }
  return null;
}
