import { test, type TestContext } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  persist,
  readConfig,
  resolveFile,
  browseFiles,
  relativeConfig,
  Trust,
  Serial,
} from "../server/projects.js";
import { ConfigSchema, type Config } from "../shared/contracts.js";
import { setTimeout as sleep } from "node:timers/promises";

const config: Config = {
  version: 1,
  buttons: [
    {
      id: "test",
      icon: "play",
      label: "构建",
      mode: "terminal",
      action: { type: "command", text: "echo OK" },
    },
  ],
};
function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
async function folder(t: TestContext, init = true) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "paseo-test-"));
  t.onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  if (init) git(root, "init", "-q");
  return root;
}
test("reject duplicate button IDs and invalid input", () => {
  assert.throws(() =>
    ConfigSchema.parse({ ...config, buttons: config.buttons.concat(config.buttons) }),
  );
  assert.throws(() => ConfigSchema.parse({ version: 2, buttons: [] }));
  assert.throws(() =>
    ConfigSchema.parse({ version: 1, buttons: [{ ...config.buttons[0], label: " " }] }),
  );
});
test("unignored file prompts without changing the repository", async (t) => {
  const root = await folder(t);
  const before = await fs.readFile(path.join(root, ".git/info/exclude"), "utf8");
  assert.equal(await persist(root, "new", config), false);
  assert.equal((await readConfig(root)).revision, "new");
  assert.equal(git(root, "status", "--short"), "");
  assert.equal(await fs.readFile(path.join(root, ".git/info/exclude"), "utf8"), before);
});
for (const choice of ["local", "project"] as const)
  test("nested project ignore: " + choice, async (t) => {
    const top = await folder(t),
      root = path.join(top, "子 项目[dev]");
    await fs.mkdir(root);
    const rule = path.join(
      choice === "local" ? top : root,
      choice === "local" ? ".git/info/exclude" : ".gitignore",
    );
    await fs.writeFile(rule, "# keep");
    assert.ok(await persist(root, "new", config, choice));
    const first = await fs.readFile(rule, "utf8");
    assert.match(first, /^# keep\r?\n/);
    assert.equal(git(root, "check-ignore", "--", relativeConfig), relativeConfig);
    const saved = await readConfig(root);
    assert.deepEqual(saved.config, config);
    await persist(root, saved.revision, config);
    assert.equal(await fs.readFile(rule, "utf8"), first);
    assert.equal(git(top, "status", "--short").includes(relativeConfig), false);
  });
test("tracked file never gets silently overwritten", async (t) => {
  const root = await folder(t);
  await fs.writeFile(path.join(root, ".gitignore"), ".paseo/\n");
  await persist(root, "new", config);
  git(root, "add", "-f", relativeConfig);
  const next = await readConfig(root);
  await assert.rejects(persist(root, next.revision, { version: 1, buttons: [] }, "local"), /跟踪/);
  assert.deepEqual((await readConfig(root)).config, config);
});
test("linked Git working tree resolves its own project file and shared local exclude", async (t) => {
  const dir = await folder(t, false),
    main = path.join(dir, "main"),
    worktree = path.join(dir, "worktree");
  await fs.mkdir(main);
  git(main, "init", "-q");
  git(
    main,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "fixture",
  );
  git(main, "worktree", "add", "--detach", worktree);
  assert.equal(await persist(worktree, "new", config), false);
  assert.equal(await persist(worktree, "new", config, "local"), true);
  assert.equal(git(worktree, "check-ignore", relativeConfig), relativeConfig);
  assert.equal(git(worktree, "status", "--short"), "");
  assert.equal((await readConfig(main)).revision, "new");
});
test("ordinary folder, stale edits, malformed JSON", async (t) => {
  const root = await folder(t, false);
  assert.ok(await persist(root, "new", config));
  await assert.rejects(persist(root, "new", config), /修改/);
  await fs.writeFile(path.join(root, relativeConfig), "{bad");
  await assert.rejects(readConfig(root), /修复/);
  await assert.rejects(persist(root, "invalid", config));
  assert.equal(await fs.readFile(path.join(root, relativeConfig), "utf8"), "{bad");
});
test("resolve in the selected worktree and reject out-of-tree paths", async (t) => {
  const root = await folder(t, false),
    one = path.join(root, "a"),
    two = path.join(root, "b");
  for (const dir of [one, two]) {
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, "文件 名.cmd"), dir);
  }
  assert.equal((await browseFiles(two, ""))[0].name, "文件 名.cmd");
  for (const dir of [one, two])
    assert.equal(await fs.readFile(await resolveFile(dir, "文件 名.cmd"), "utf8"), dir);
  await assert.rejects(resolveFile(two, "../a/文件 名.cmd"));
  await assert.rejects(resolveFile(two, path.join(one, "文件 名.cmd")));
  await fs.symlink(
    one,
    path.join(two, "outside"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(resolveFile(two, "outside/文件 名.cmd"), /超出/);
});
test("trust is scoped to root, button and execution settings", async (t) => {
  const home = await folder(t, false),
    b = config.buttons[0],
    trust = new Trust(home);
  assert.equal(await trust.approved("one", b), false);
  await trust.approve("one", b);
  assert.equal(await new Trust(home).approved("one", b), true);
  assert.equal(await trust.approved("two", b), false);
  assert.equal(
    await trust.approved("one", { ...b, action: { type: "command", text: "echo changed" } }),
    false,
  );
});
test("serialize writes to the same root even after an error", async () => {
  const mutex = new Serial(),
    events: string[] = [];
  await Promise.allSettled([
    mutex.with("p", async () => {
      await sleep(25);
      events.push("first");
      throw Error("failed");
    }),
    mutex.with("p", async () => events.push("second")),
  ]);
  assert.deepEqual(events, ["first", "second"]);
});
