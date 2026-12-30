import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PaseoApi } from "./sdk.js";
import type { Launch } from "./launch.js";
import { message } from "./projects.js";

// The worker owns the PTY. Keep it alive after the command exits so output remains visible.
// Pass user input via a private JSON file, never through a generated shell program.
const runner = String.raw`
const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path')
const dir=__dirname
const put=(name,text)=>{const target=path.join(dir,name);fs.writeFileSync(target+'.part',text);fs.renameSync(target+'.part',target)}
const input=path.join(dir,'input.json')
const task=JSON.parse(fs.readFileSync(input,'utf8'))
process.title=task.name
fs.unlinkSync(input)
let finished=false
function finish(code,error){
 if(finished)return
 finished=true
 if(error)console.error(error)
 console.log('\n[Script Buttons] Exit: '+(code??'interrupted'))
 put('result',JSON.stringify({code,error}))
 const win=process.platform==='win32'
 const shell=cp.spawn(win?(process.env.ComSpec||'cmd.exe'):(process.env.SHELL||'/bin/sh'),win?['/d']:[],{stdio:'inherit'})
 shell.on('error',()=>process.exit(1))
 shell.on('exit',()=>process.exit())
}
process.on('SIGINT',()=>{})
const child=cp.spawn(task.file,task.args,{
  stdio:'inherit',
  env:task.env?{...process.env,...task.env}:process.env,
  windowsVerbatimArguments:task.windowsVerbatimArguments
})
child.on('error',err=>finish(null,err.message))
child.on('exit',(code,signal)=>finish(code,signal||undefined))
`;
export async function openTerminal(
  paseo: PaseoApi,
  workspaceId: string,
  cwd: string,
  name: string,
  spec: Launch,
) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "paseo-buttons-"));
  const cleanup = () => fs.rm(dir, { force: true, recursive: true }).catch(() => {});
  try {
    const script = path.join(dir, "run.cjs");
    await fs.writeFile(script, runner, { mode: 0o600 });
    await fs.writeFile(path.join(dir, "input.json"), JSON.stringify({ ...spec, name }), {
      mode: 0o600,
    });
    const terminal = await paseo.workspaces.ref(workspaceId).terminals.create({
      name,
      cwd,
      command: process.versions.electron ? "node" : process.execPath,
      args: [script],
    });
    const start = Date.now();
    return {
      terminal,
      cleanup,
      async result(): Promise<{ code: number | null; error?: string } | null> {
        try {
          return JSON.parse(await fs.readFile(path.join(dir, "result"), "utf8"));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
        if (Date.now() - start > 20000) {
          try {
            await fs.access(path.join(dir, "input.json"));
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw Error(message(e), { cause: e });
          }
          return { code: null, error: "终端启动程序没有响应，请检查 Node.js" };
        }
        return null;
      },
    };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
