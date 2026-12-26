import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { onTestFinished, test, vi } from "vitest";
import { readAppVolume } from "../server/credentials.js";
import { serveLiveDictation } from "../server/live.js";
import { type HelperProcess, startVolumeDucker } from "../server/volume.js";

class FakeHelper extends EventEmitter implements HelperProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  commands = "";
  constructor() {
    super();
    this.stdin.on("data", (data) => (this.commands += data));
    this.stdin.on("end", () => this.emit("close"));
  }
}

function start() {
  const helpers: FakeHelper[] = [];
  const ducker = startVolumeDucker(async () => {
    helpers.push(new FakeHelper());
    return helpers.at(-1)!;
  });
  return { ducker, helpers };
}

test("lowers once for overlapping dictations and restores after the last", async () => {
  const { ducker, helpers } = start();
  await tick();
  const first = ducker.duck(20);
  const second = ducker.duck(20);
  first();
  first();
  await tick();
  assert.equal(helpers[0]!.commands, "duck 20\n");
  second();
  await tick();
  assert.equal(helpers[0]!.commands, "duck 20\nrestore\n");
  await ducker.close();
});

test("lowers as soon as the helper runs, also after it died", async () => {
  const { ducker, helpers } = start();
  const release = ducker.duck(10);
  await tick();
  helpers[0]!.stdout.write("ready\n");
  await tick();
  helpers[0]!.emit("close");
  await tick();
  assert.deepEqual(
    helpers.map((helper) => helper.commands),
    ["duck 10\n", "duck 10\n"],
  );
  release();
  await ducker.close();
});

test("gives up on a helper that never gets ready", async () => {
  const { ducker, helpers } = start();
  await tick();
  helpers[0]!.emit("close");
  await tick();
  ducker.duck(20)();
  assert.equal(helpers.length, 1);
  await ducker.close();
});

test("keeps other apps at 20% unless the settings say otherwise", async () => {
  assert.equal(await readAppVolume("/no/such/folder"), 20);
});

/** The subscription and RPC handlers of the plugin, on a signed-in host without a network. */
async function serve() {
  const home = await mkdtemp(join(tmpdir(), "dictation-"));
  await writeFile(join(home, "auth.json"), JSON.stringify({ tokens: { access_token: "t" } }));
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("PASEO_HOME", home);
  vi.stubGlobal(
    "WebSocket",
    class extends EventTarget {
      send() {}
      close() {}
    },
  );
  const handlers = new Map<string, (input: object, context: object) => Promise<unknown>>();
  const server = {
    handle: (contract: { name: string }, handler: never) => handlers.set(contract.name, handler),
  } as unknown as PluginServerContext;
  const log: string[] = [];
  const stop = serveLiveDictation(server, {
    duck: (percent) => {
      log.push(`duck ${percent}`);
      return () => log.push("restore");
    },
    close: async () => {},
  });
  onTestFinished(async () => {
    stop();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(home, { recursive: true });
  });
  const call = (name: string, input: object) =>
    handlers.get(name)!({ sessionId: "s", ...input }, { push: async () => {} });
  return { log, call };
}

test("lowers other apps only when the app on this computer asks", async () => {
  const { log, call } = await serve();
  await call("dictation.live", { lowerOtherApps: false });
  await call("dictation.live", {});
  assert.deepEqual(log, []);
  await call("dictation.live", { lowerOtherApps: true });
  assert.deepEqual(log, ["duck 20"]);
});

test("restores when the microphone stops, before the last words arrive", async () => {
  const { log, call } = await serve();
  await call("dictation.live", { lowerOtherApps: true });
  void call("dictation.finish", {}).catch(() => {});
  assert.deepEqual(log, ["duck 20", "restore"]);
});

test("restores when a dictation is cancelled", async () => {
  const { log, call } = await serve();
  const release = (await call("dictation.live", { lowerOtherApps: true })) as () => void;
  release();
  assert.deepEqual(log, ["duck 20", "restore"]);
});
