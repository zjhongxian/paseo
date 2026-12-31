import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { createRequire } from "node:module";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPaseoApi } from "@getpaseo/client";
const require = createRequire(import.meta.url);
const pino = require("pino"),
  WS = require("ws");
if (process.platform !== "win32") throw Error("This smoke test runs Windows .cmd fixtures");
const home = await fs.mkdtemp(path.join(os.tmpdir(), "sbtn-"));
process.env.PASEO_HOME = home;
process.env.PASEO_RELAY_ENABLED = "0";
const { createPaseoDaemon } =
  await import("../../../packages/server/dist/server/server/bootstrap.js");
const { loadConfig } = await import("../../../packages/server/dist/server/server/config.js");

await fs.writeFile(path.join(home, "config.json"), JSON.stringify({ pluginsEnabled: false }));
const directory = path.join(home, "脚本 project");
await fs.mkdir(directory);
const config = loadConfig(home, { env: { PASEO_RELAY_ENABLED: "0" } });
assert.equal(config.pluginsEnabled, false);
const daemon = await createPaseoDaemon(
  {
    ...config,
    speech: undefined,
    listen: "127.0.0.1:0",
    mcpEnabled: false,
    daemonVersion: "0.22.3",
    relayEnabled: false,
    agentClients: {},
  },
  pino({ level: "error" }),
  { lazyTerminalWorker: true },
);
await daemon.start();
const url = "ws://127.0.0.1:" + daemon.getListenTarget().port + "/ws";
const client = new DaemonClient({
  clientId: "clid_script_buttons_test",
  appVersion: "0.22.3",
  url,
  webSocketFactory: (address, opts) => new WS(address, opts?.protocols, { headers: opts?.headers }),
});
const api = createPaseoApi(client);
let ok = false;
const id = "script-buttons";
const call = (m, d) => client.invokePluginRpc(id, "buttons." + m, d);
try {
  await client.connect();
  assert.deepEqual(await client.listPlugins(), []);
  const plugin = (await client.getPluginCatalog()).find((entry) => entry.id === id);
  assert.ok(plugin?.clientBundle, "Expected the built-in client without installing a plugin");
  const w = await api.workspaces.create({
    source: { kind: "directory", path: directory },
    title: "Scripts",
  });
  console.log("workspace", w.id, w.directory);
  const ctx = { workspaceId: w.id };
  const events = [];
  const observer = client.observePluginRpc(id, "buttons.watch", {});
  observer.subscribe({
    snapshot: (x) => console.log("snapshot", x.error),
    update: (m) => {
      events.push(m);
    },
  });
  await observer.ready;
  const state = await call("read", ctx);
  assert.equal(state.buttons.length, 0);
  const bg = {
    id: "bg",
    icon: "hammer-blue",
    mode: "background",
    label: "测试",
    action: { type: "command", text: "echo sandbox-test && exit /b 7" },
  };
  const term = {
    ...bg,
    id: "term",
    mode: "terminal",
    action: { type: "file", path: "say hi.cmd", args: ["hello world"] },
  };
  await fs.writeFile(
    path.join(directory, "say hi.cmd"),
    "@echo off\r\necho script-button-ok %~1\r\nexit /b 0\r\n",
  );
  const folder = { ...bg, id: "folder", mode: "open", action: { type: "folder", path: "." } };
  const shortcut = {
    ...term,
    id: "link",
    mode: "open",
    action: { type: "file", path: "项目启动.lnk", args: ["追加 参数"] },
  };
  const fixture = path.join(home, "程序 样本.cjs");
  await fs.writeFile(
    fixture,
    "require('node:fs').writeFileSync('shortcut-output.json',JSON.stringify(process.argv.slice(2)));process.exit(11)",
  );
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      [
        "$ErrorActionPreference='Stop'",
        "$link=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TEST_LINK)",
        "$link.TargetPath=$env:TEST_EXE",
        "$link.WorkingDirectory=$env:TEST_DIR",
        "$link.Arguments=$env:TEST_ARGS",
        "$link.WindowStyle=7",
        "$link.Save()",
      ].join("; "),
    ],
    {
      windowsHide: true,
      env: {
        ...process.env,
        TEST_LINK: path.join(directory, shortcut.action.path),
        TEST_EXE: process.execPath,
        TEST_DIR: home,
        TEST_ARGS: '"' + fixture + '" "stored arg"',
      },
    },
  );
  const open = {
    ...shortcut,
    id: "open",
    mode: "open",
    action: { ...shortcut.action, args: [] },
  };
  const unreal = {
    ...open,
    id: "unreal",
    action: { type: "file", path: "示例.uproject", args: [] },
  };
  // Verify round-tripping .uproject without opening an editor on the test machine.
  const buttonsConfig = { version: 1, buttons: [bg, term, folder, shortcut, open, unreal] };
  let saved = await call("save", {
    ...ctx,
    revision: state.revision,
    config: buttonsConfig,
    edited: "bg",
  });
  if (saved.kind === "choose")
    saved = await call("save", {
      ...ctx,
      revision: state.revision,
      config: buttonsConfig,
      edited: "bg",
      choice: "local",
    });
  console.log("saved", saved.kind);
  for (const button of buttonsConfig.buttons) {
    if (button === unreal || button === folder) continue;
    const input = { ...ctx, id: button.id, revision: saved.data.revision };
    let task = await call("run", input);
    if (task.kind === "review") task = await call("run", { ...input, confirm: true });
    console.log("launch", task);
    let status = task.run;
    for (let i = 0; i < 48 && !status.ended; i++) {
      await sleep(450);
      status = (await call("read", ctx)).runs.find((r) => r.id === button.id);
    }
    console.log("exit", status);
    const stream = client.observePluginRpc(id, "buttons.logs", { ...ctx, runId: status.runId });
    const logs = [];
    stream.subscribe({ snapshot() {}, update: (event) => logs.push(JSON.stringify(event)) });
    await stream.ready;
    await sleep(500);
    await stream.release();

    if (status.terminalId)
      await api.terminals
        .ref(status.terminalId)
        .kill()
        .catch(() => {});
    if (button === open) {
      assert.equal(status.state, "success");
      assert.equal(status.terminalId, undefined);
      const output = path.join(home, "shortcut-output.json");
      for (let i = 0; i < 50 && !(await fs.stat(output).catch(() => null)); i++) await sleep(100);
      assert.deepEqual(JSON.parse(await fs.readFile(output, "utf8")), ["stored arg"]);
      assert.ok(logs.join("").includes("系统默认应用"));
    } else if (button === shortcut) {
      assert.equal(status.exit, 0);
      const output = path.join(home, "shortcut-output.json");
      for (let i = 0; i < 50 && !(await fs.stat(output).catch(() => null)); i++) await sleep(100);
      assert.deepEqual(
        JSON.parse(await fs.readFile(path.join(home, "shortcut-output.json"), "utf8")),
        ["stored arg", "追加 参数"],
      );
      await fs.unlink(path.join(home, "shortcut-output.json"));
    } else {
      assert.equal(status.exit, button === bg ? 7 : 0);
      const expected = {
        bg: "sandbox-test",
        term: "script-button-ok hello world",
      };
      assert.ok(logs.join("").includes(expected[button.id]));
    }
  }
  assert.ok(
    events.some(
      (event) => event.payload?.event?.data?.buttons?.length === buttonsConfig.buttons.length,
    ),
  );
  await observer.release();

  assert.deepEqual((await call("read", ctx)).buttons, buttonsConfig.buttons);

  ok = true;
} catch (e) {
  console.error(e);
  console.error((await client.getPluginLogs(id).catch(() => [])).slice(-6));
} finally {
  await api.dispose();
  await client.close();
  await daemon.stop();
  await fs
    .rm(home, { recursive: true, force: true, maxRetries: 3 })
    .catch((e) => console.warn(e.message));
  console.log("done", ok);
  process.exit(ok ? 0 : 1);
}
