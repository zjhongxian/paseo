import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

import { SessionConfigOption } from "@agentclientprotocol/sdk";
import { describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createTempDir } from "../../../test-utils/temp-dir.js";
import { discoverKimiDesktop } from "./kimi-desktop.js";
import { type SpawnedACPProcess } from "./acp-agent.js";
import { KimiACPAgentClient } from "./kimi-acp-agent.js";

function modelConfigOption(currentValue: string): SessionConfigOption {
  return {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue,
    options: [
      { value: "kimi-for-coding", name: "K2.7 Coding Fast" },
      { value: "kimi-k3", name: "K3" },
    ],
  };
}

function booleanThinkingConfigOption(): SessionConfigOption {
  return {
    id: "thinking",
    name: "Thinking",
    category: "thought_level",
    type: "select",
    currentValue: "off",
    options: [
      { value: "off", name: "Off" },
      { value: "on", name: "On" },
    ],
  };
}

function effortThinkingConfigOption(): SessionConfigOption {
  return {
    id: "thinking",
    name: "Thinking",
    category: "thought_level",
    type: "select",
    currentValue: "medium",
    options: [
      { value: "off", name: "Off" },
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ],
  };
}

function createKimiClient(spawnProcess: () => Promise<SpawnedACPProcess>): KimiACPAgentClient {
  class TestKimiACPAgentClient extends KimiACPAgentClient {
    protected override async spawnProcess(): Promise<SpawnedACPProcess> {
      return spawnProcess();
    }

    protected override async closeProbe(): Promise<void> {}
  }

  return new TestKimiACPAgentClient({
    logger: createTestLogger(),
    command: ["kimi", "acp"],
    providerId: "kimi",
    label: "Kimi Code CLI",
  });
}

describe("KimiACPAgentClient per-model thinking options", () => {
  test("probes each model so a boolean model and an effort-level model keep distinct thinking options", async () => {
    const setSessionConfigOption = vi.fn(async ({ value }: { value: string }) => ({
      configOptions:
        value === "kimi-k3"
          ? [modelConfigOption(value), effortThinkingConfigOption()]
          : [modelConfigOption(value), booleanThinkingConfigOption()],
    }));

    const client = createKimiClient(
      async () =>
        ({
          child: { kill: vi.fn(), exitCode: 0, signalCode: null, once: vi.fn() },
          connection: {
            newSession: vi.fn().mockResolvedValue({
              sessionId: "session-1",
              configOptions: [modelConfigOption("kimi-for-coding"), booleanThinkingConfigOption()],
            }),
            setSessionConfigOption,
          },
          initialize: { agentCapabilities: {} },
        }) as unknown as SpawnedACPProcess,
    );

    const catalog = await client.fetchCatalog({
      scope: "workspace",
      cwd: "/tmp/acp-kimi-thinking",
      force: false,
    });

    expect(setSessionConfigOption).toHaveBeenCalledTimes(2);
    expect(setSessionConfigOption).toHaveBeenNthCalledWith(1, {
      sessionId: "session-1",
      configId: "model",
      value: "kimi-for-coding",
    });
    expect(setSessionConfigOption).toHaveBeenNthCalledWith(2, {
      sessionId: "session-1",
      configId: "model",
      value: "kimi-k3",
    });

    const kimiForCoding = catalog.models.find((model) => model.id === "kimi-for-coding");
    const kimiK3 = catalog.models.find((model) => model.id === "kimi-k3");

    expect(kimiForCoding?.thinkingOptions).toEqual([
      expect.objectContaining({ id: "off", isDefault: true }),
      expect.objectContaining({ id: "on", isDefault: false }),
    ]);
    expect(kimiK3?.thinkingOptions).toEqual([
      expect.objectContaining({ id: "off", isDefault: false }),
      expect.objectContaining({ id: "low", isDefault: false }),
      expect.objectContaining({ id: "medium", isDefault: true }),
      expect.objectContaining({ id: "high", isDefault: false }),
    ]);
  });

  test("skips per-model probing when the provider reports a single model", async () => {
    const setSessionConfigOption = vi.fn();

    const client = createKimiClient(
      async () =>
        ({
          child: { kill: vi.fn(), exitCode: 0, signalCode: null, once: vi.fn() },
          connection: {
            newSession: vi.fn().mockResolvedValue({
              sessionId: "session-1",
              configOptions: [
                {
                  id: "model",
                  name: "Model",
                  category: "model",
                  type: "select",
                  currentValue: "kimi-for-coding",
                  options: [{ value: "kimi-for-coding", name: "K2.7 Coding Fast" }],
                },
                booleanThinkingConfigOption(),
              ],
            }),
            setSessionConfigOption,
          },
          initialize: { agentCapabilities: {} },
        }) as unknown as SpawnedACPProcess,
    );

    await client.fetchCatalog({ scope: "workspace", cwd: "/tmp/acp-kimi-single", force: false });

    expect(setSessionConfigOption).not.toHaveBeenCalled();
  });

  test("probes each model when session/new has no thought_level so a later model can still expose thinking options", async () => {
    const setSessionConfigOption = vi.fn(async ({ value }: { value: string }) => ({
      configOptions:
        value === "kimi-k3"
          ? [modelConfigOption(value), effortThinkingConfigOption()]
          : [modelConfigOption(value)],
    }));

    const client = createKimiClient(
      async () =>
        ({
          child: { kill: vi.fn(), exitCode: 0, signalCode: null, once: vi.fn() },
          connection: {
            newSession: vi.fn().mockResolvedValue({
              sessionId: "session-1",
              configOptions: [modelConfigOption("kimi-for-coding")],
            }),
            setSessionConfigOption,
          },
          initialize: { agentCapabilities: {} },
        }) as unknown as SpawnedACPProcess,
    );

    const catalog = await client.fetchCatalog({
      scope: "workspace",
      cwd: "/tmp/acp-kimi-no-thinking",
      force: false,
    });

    expect(setSessionConfigOption).toHaveBeenCalledTimes(2);

    const kimiForCoding = catalog.models.find((model) => model.id === "kimi-for-coding");
    const kimiK3 = catalog.models.find((model) => model.id === "kimi-k3");
    expect(kimiForCoding?.thinkingOptions).toBeUndefined();
    expect(kimiForCoding?.defaultThinkingOptionId).toBeUndefined();
    expect(kimiK3?.thinkingOptions).toEqual([
      expect.objectContaining({ id: "off", isDefault: false }),
      expect.objectContaining({ id: "low", isDefault: false }),
      expect.objectContaining({ id: "medium", isDefault: true }),
      expect.objectContaining({ id: "high", isDefault: false }),
    ]);
    expect(kimiK3?.defaultThinkingOptionId).toBe("medium");
  });

  test("omits thinking options when a model's probe fails instead of keeping another model's list", async () => {
    const setSessionConfigOption = vi.fn(async ({ value }: { value: string }) => {
      if (value === "kimi-k3") {
        throw new Error("probe rejected model switch");
      }
      return { configOptions: [modelConfigOption(value), booleanThinkingConfigOption()] };
    });

    const client = createKimiClient(
      async () =>
        ({
          child: { kill: vi.fn(), exitCode: 0, signalCode: null, once: vi.fn() },
          connection: {
            newSession: vi.fn().mockResolvedValue({
              sessionId: "session-1",
              configOptions: [modelConfigOption("kimi-for-coding"), booleanThinkingConfigOption()],
            }),
            setSessionConfigOption,
          },
          initialize: { agentCapabilities: {} },
        }) as unknown as SpawnedACPProcess,
    );

    const catalog = await client.fetchCatalog({
      scope: "workspace",
      cwd: "/tmp/acp-kimi-probe-error",
      force: false,
    });

    const kimiForCoding = catalog.models.find((model) => model.id === "kimi-for-coding");
    const kimiK3 = catalog.models.find((model) => model.id === "kimi-k3");
    expect(kimiForCoding?.thinkingOptions).toEqual([
      expect.objectContaining({ id: "off", isDefault: true }),
      expect.objectContaining({ id: "on", isDefault: false }),
    ]);
    expect(kimiK3?.thinkingOptions).toBeUndefined();
    expect(kimiK3?.defaultThinkingOptionId).toBeUndefined();
  });
});

test("Kimi discovers a live desktop on loopback, skipping stale and remote instances", async () => {
  const home = await createTempDir("kimi desktop ");
  const dir = join(home, "server", "instances");
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    res.end("# Kimi Agent Protocol (KAP) Runtime Guide");
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP server");
    await mkdir(dir, { recursive: true });
    await writeFile(join(home, "server.token"), "fixture-token\n");
    const record = {
      product: "kimi-code-desktop",
      pid: process.pid,
      host: "127.0.0.1",
      port: address.port,
      started_at: 1,
    };
    await writeFile(join(dir, "bad.json"), "{");
    await writeFile(
      join(dir, "remote.json"),
      JSON.stringify({ ...record, host: "127.0.0.1.evil.invalid" }),
    );
    await writeFile(join(dir, "stale.json"), JSON.stringify({ ...record, pid: 0 }));
    expect(await discoverKimiDesktop(home)).toBeNull();
    await writeFile(join(dir, "live.json"), JSON.stringify(record));
    expect(await discoverKimiDesktop(home)).toBeTruthy();
    expect(requests).toEqual(["GET /api/v1/kap.md Bearer fixture-token"]);
  } finally {
    server.close();
  }
});

test.runIf(process.platform === "win32")(
  "Windows Kimi uses Desktop for discovery and sessions when the CLI is missing",
  async () => {
    const home = await createTempDir("kimi desktop ");
    const dir = join(home, "server", "instances");
    let created = 0;
    let promptId = "";
    let model = "";
    let decision = "";
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      const ok = (data: unknown) => res.end(JSON.stringify({ code: 0, data }));
      switch (req.url?.split("?")[0]) {
        case "/api/v1/kap.md":
          return res.end("# Kimi Agent Protocol");
        case "/api/v1/models":
          return ok({
            items: [
              { provider: "managed:kimi", model: "kimi/k3" },
              { provider: "kimi", model: "fast" },
            ],
          });
        case "/api/v1/workspaces":
          return ok({ items: [] });
        case "/api/v1/sessions":
          created++;
          return ok({ id: "session1", workspace_root: body.workspace_root });
        case "/api/v1/sessions/session1":
          return ok({ id: "session1", workspace_root: home });
        case "/api/v1/sessions/session1/profile":
          model = body.agent_config.model ?? "kimi/k3";
          return ok({ agent: { model } });
        case "/api/v1/sessions/session1/prompts":
          promptId = body.prompt_id;
          return ok({ status: "running" });
        case "/api/v1/sessions/session1/interactions/check":
          decision = body.decision;
          return ok({});
        case "/api/v1/sessions/session1:wait":
          if (!decision)
            return ok({
              session: { activity: "turn" },
              pending_interactions: [
                {
                  interaction_id: "check",
                  kind: "approval",
                  request: { tool_name: "Edit", action: "Edit file" },
                },
              ],
            });
          return ok({
            session: { activity: "idle", last_turn_outcome: "completed" },
            pending_interactions: [],
          });
        case "/api/v1/sessions/session1/agents/main/turns":
          return ok({
            has_more: false,
            turns: [
              {
                ordinal: 0,
                items: [
                  { type: "user_message", item_id: "user", text: "hi", prompt_ids: [promptId] },
                  {
                    type: "assistant_message",
                    item_id: "message",
                    text: decision ? "hello from desktop" : "hello",
                  },
                ],
              },
            ],
          });
        default:
          return res.writeHead(404).end();
      }
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected TCP server");
      await mkdir(dir, { recursive: true });
      await writeFile(join(home, "server.token"), "fixture-token");
      await writeFile(
        join(dir, "desktop.json"),
        JSON.stringify({
          product: "kimi-code-desktop",
          pid: process.pid,
          host: "127.0.0.1",
          port: address.port,
          started_at: 1,
        }),
      );
      const env = { PATH: home, KIMI_CODE_HOME: home, KIMI_INSTALL_DIR: home, LOCALAPPDATA: home };
      const client = new KimiACPAgentClient({
        logger: createTestLogger(),
        command: ["kimi", "acp"],
        env,
      });
      expect(await client.isAvailable()).toBe(true);
      const custom = new KimiACPAgentClient({
        logger: createTestLogger(),
        command: ["missing-kimi-custom", "acp"],
        env,
      });
      expect(await custom.isAvailable()).toBe(false);
      const catalog = await client.fetchCatalog({ scope: "global", force: true });
      expect(catalog.models.map((m) => m.id)).toEqual(["kimi/k3", "kimi/fast"]);
      expect(created).toBe(0);
      const session = await client.createSession({
        provider: "acp",
        cwd: home,
        model: "kimi/fast",
      });
      const handle = session.describePersistence();
      try {
        expect(created).toBe(1);
        expect(model).toBe("kimi/fast");
        session.subscribe((event) => {
          if (event.type === "permission_requested")
            void session.respondToPermission(event.request.id, { behavior: "deny" });
        });
        expect((await session.run("hi")).finalText).toBe("hello from desktop");
        expect(decision).toBe("rejected");
      } finally {
        await session.close();
      }
      if (!handle) throw new Error("Missing persistence handle");
      const resumed = await client.resumeSession(handle);
      try {
        expect(resumed.describePersistence()?.sessionId).toBe("session1");
        expect(created).toBe(1);
      } finally {
        await resumed.close();
      }
    } finally {
      server.close();
    }
  },
);
