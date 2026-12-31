import { test, type TestContext } from "vitest";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import type { PaseoApi } from "../server/sdk.js";
import { active, ButtonSchema, StoredConfigSchema, type Button } from "../shared/contracts.js";
import { Job, Jobs } from "../server/runs.js";
import { defaultAppSpec, launchSpec } from "../server/launch.js";
const win = process.platform === "win32";
const noop = {} as PaseoApi;
function button(id: string, text: string): Button {
  return { id, label: id, icon: "play", mode: "background", action: { type: "command", text } };
}
async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "buttons-测试 ")),
    ws = { root, cwd: root, workspaceId: "workspace" };
  const jobs = new Jobs(() => {});
  t.onTestFinished(async () => {
    await jobs.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { jobs, ws };
}
async function done(job: Job) {
  for (let i = 0; i < 120 && active(job.info); i++) await sleep(60);
  assert.ok(!active(job.info));
}
test("default application mode only accepts a file and preserves existing modes", () => {
  const b = button("open", "echo ok");
  assert.ok(ButtonSchema.safeParse(b).success);
  assert.ok(!ButtonSchema.safeParse({ ...b, mode: "open" }).success);
  const file = { ...b, mode: "open", action: { type: "file", path: "游戏.uproject", args: [] } };
  assert.ok(ButtonSchema.safeParse(file).success);
  assert.ok(
    !ButtonSchema.safeParse({ ...file, action: { ...file.action, args: ["unexpected"] } }).success,
  );
});
test("default application mode treats every filename as data, including Unreal project paths", async (t) => {
  const { ws } = await fixture(t);
  const cwd = path.join(ws.root, "worktree");
  await fs.mkdir(cwd);
  for (const name of ["城市场景 & Debug.uproject", "sample.other-type", "README", "test.cmd"]) {
    const target = path.join(cwd, name);
    await fs.writeFile(target, "fixture");
    const spec = await defaultAppSpec(cwd, name);
    const resolved = await fs.realpath(target);
    if (win) {
      assert.equal(spec.env?.PASEO_BUTTON_FILE, resolved);
      assert.match(spec.args.at(-1)!, /UseShellExecute = \$true/);
      assert.ok(!spec.args.join(" ").includes(name));
      assert.ok(!spec.args.join(" ").includes("WaitForExit"));
    } else assert.deepEqual(spec.args, [resolved]);
  }
  const external = path.join(ws.root, "outside.uproject");
  await fs.writeFile(external, "fixture");
  const spec = await defaultAppSpec(cwd, external);
  assert.equal(spec.env?.PASEO_BUTTON_FILE ?? spec.args[0], external);
  await assert.rejects(defaultAppSpec(cwd, ws.root), /目录/);
  await assert.rejects(defaultAppSpec(cwd, "../outside.uproject"));
  await assert.rejects(defaultAppSpec(cwd, "missing.uproject"));
});
test("exit code and captured output from fast commands", async (t) => {
  const { ws, jobs } = await fixture(t);
  const b = button("fast", "echo stdout && echo error 1>&2 && " + (win ? "exit /b 7" : "exit 7"));
  await jobs.start(ws, b, noop);
  const job = jobs.current(ws.workspaceId, b.id)!;
  await done(job);
  assert.equal(job.info.exit, 7);
  assert.match(job.text, /stdout/);
  assert.match(job.text, /error/);
});
test("file mode preserves spaces and command metacharacters", async (t) => {
  const { ws, jobs } = await fixture(t);
  const file = win ? "测试 build.cmd" : "测试 build.sh";
  await fs.writeFile(
    path.join(ws.root, file),
    win ? "@echo off\r\necho %1\r\nexit /b 0\r\n" : 'echo "$1"\n',
  );
  const b = button("file", "");
  b.action = { type: "file", path: file, args: ["one & two"] };
  await jobs.start(ws, b, noop);
  const job = jobs.current(ws.workspaceId, b.id)!;
  await done(job);
  assert.equal(job.info.exit, 0);
  assert.match(job.text, /one & two/);
  if (win) await assert.rejects(launchSpec(ws.root, { ...b.action, args: ['" & echo injected'] }));
});
test("only scripts can use an independent terminal and program paths cannot be executed as scripts", async (t) => {
  const { ws } = await fixture(t);
  for (const name of ["external.exe", "其他.LNK", "text.txt", "README", "test.uproject"]) {
    const action = { type: "file" as const, path: name, args: [] };
    for (const mode of ["terminal", "background", "external"])
      assert.equal(
        ButtonSchema.safeParse({ ...button("script", ""), mode, action }).success,
        false,
      );
    await assert.rejects(launchSpec(ws.root, action), /仅支持脚本/);
  }
  assert.equal(
    ButtonSchema.safeParse({ ...button("cmd", "echo hi"), mode: "external" }).success,
    false,
  );
  assert.equal(
    ButtonSchema.safeParse({
      ...button("script", ""),
      mode: "external",
      action: { type: "file", path: "build.CMD", args: [] },
    }).success,
    true,
  );
});
test("open folder accepts roots and real subfolders but not a file", async (t) => {
  const { ws } = await fixture(t);
  const dir = path.join(ws.root, "输出 目录");
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, "example.txt"), "hi");
  for (const selected of [".", "输出 目录", dir]) {
    const spec = await defaultAppSpec(ws.cwd, selected, true);
    const expected = path.isAbsolute(selected)
      ? dir
      : await fs.realpath(path.resolve(ws.root, selected));
    assert.equal(spec.env?.PASEO_BUTTON_FILE ?? spec.args[0], expected);
  }
  await assert.rejects(defaultAppSpec(ws.root, "输出 目录/example.txt", true));
  const b = { ...button("folder", ""), mode: "open", action: { type: "folder", path: "." } };
  assert.ok(ButtonSchema.safeParse(b).success);
  assert.ok(!ButtonSchema.safeParse({ ...b, mode: "background" }).success);
});
test("old EXE and LNK configurations load under open file and preserve arguments", () => {
  const buttons = ["a.exe", "C:/Tools/demo.LNK"].map((file, i) => ({
    id: "old" + i,
    label: "程序",
    icon: "play",
    mode: "background",
    action: { type: "file", path: file, args: ["--debug"] },
  }));
  const parsed = StoredConfigSchema.parse({ version: 1, buttons });
  for (const [i, b] of parsed.buttons.entries()) {
    assert.equal(b.mode, "open");
    assert.deepEqual(b.action, buttons[i].action);
  }
});
test.runIf(win)(
  "launches a real Windows shortcut with its own working directory and extra arguments",
  async (t) => {
    const { ws, jobs } = await fixture(t);
    const cwd = path.join(ws.root, "worktree");
    await fs.mkdir(cwd);
    const link = path.join(ws.root, "我的 程序.lnk");
    const script = path.join(ws.root, "test app.cjs");
    await fs.writeFile(
      script,
      "require('node:fs').writeFileSync('result.json',JSON.stringify(process.argv.slice(2)));process.exit(12)",
    );
    const setup = [
      "$ErrorActionPreference = 'Stop'",
      "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TEST_LINK)",
      "$s.TargetPath=$env:TEST_EXE",
      "$s.WorkingDirectory=$env:TEST_ROOT",
      "$s.Arguments=$env:TEST_ARGS",
      "$s.WindowStyle=7",
      "$s.Save()",
    ].join("; ");
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", setup], {
      windowsHide: true,
      env: {
        ...process.env,
        TEST_LINK: link,
        TEST_EXE: process.execPath,
        TEST_ROOT: ws.root,
        TEST_ARGS: '"' + script + '" "from shortcut"',
      },
    });
    const args = ["中文 参数", "a&b", 'a"b', "C:\\path with space\\", ""];
    const b = button("lnk", "");
    b.action = { type: "file", path: link, args };
    b.mode = "open";
    await jobs.start({ ...ws, cwd }, b, noop);
    const job = jobs.current(ws.workspaceId, b.id)!;
    await done(job);
    assert.equal(job.info.exit, 0, job.info.error || job.text);
    for (
      let i = 0;
      i < 40 && !(await fs.stat(path.join(ws.root, "result.json")).catch(() => null));
      i++
    )
      await sleep(100);
    const output = JSON.parse(await fs.readFile(path.join(ws.root, "result.json"), "utf8"));
    assert.deepEqual(output, ["from shortcut", ...args]);
  },
  15000,
);
test("duplicate click opens details; independent buttons and workspaces run concurrently", async (t) => {
  const { jobs, ws } = await fixture(t);
  const b = button("one", 'node -e "setInterval(()=>{},1000)"');
  const first = await jobs.start(ws, b, noop);
  const other = { ...ws, workspaceId: "other" };
  const second = await jobs.start(ws, b, noop);
  assert.equal(second.kind, "details");
  assert.equal(first.run.runId, second.run.runId);
  const third = await jobs.start(ws, { ...b, id: "two" }, noop);
  const fourth = await jobs.start(other, b, noop);
  assert.notEqual(first.run.runId, third.run.runId);
  assert.notEqual(first.run.runId, fourth.run.runId);
  await sleep(600);
  const job = jobs.current(ws.workspaceId, b.id)!;
  await job.stop();
  assert.equal(job.info.state, "stopped");
  assert.equal(jobs.current("other", "one")?.info.state, "running");
  assert.equal(jobs.current("workspace", "two")?.info.state, "running");
  const restarted = await jobs.start(ws, button("one", "echo again"), noop);
  assert.notEqual(restarted.run.runId, first.run.runId);
  assert.throws(() => jobs.find(ws.workspaceId, first.run.runId));
  await done(jobs.current(ws.workspaceId, b.id)!);
});
test("missing script reports failure and can be retried", async (t) => {
  const { ws, jobs } = await fixture(t);
  const b = button("broken", "");
  b.action = { type: "file", path: "missing.cmd", args: [] };
  const result = await jobs.start(ws, b, noop);
  assert.equal(result.run.state, "failed");
  assert.ok(result.run.error);
  assert.equal((await jobs.start(ws, button("broken", "echo ok"), noop)).kind, "started");
});
test("large output is truncated and marked", () => {
  const j = new Job("w", "root", button("test", "echo ok"), () => {});
  j.append("x".repeat(1200000) + "END");
  assert.ok(j.truncated);
  assert.ok(j.text.endsWith("END"));
  assert.ok(Buffer.byteLength(j.text) <= 1024 * 1024);
});
