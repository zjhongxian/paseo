import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PaseoApi } from "./sdk.js";
import { terminate, type Launch } from "./launch.js";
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
let log='',dirty=false
function flush(){
 if(!dirty)return
 dirty=false
 try{put('output',log)}catch{dirty=true}
}
function display(stream,data){
 stream.write(data)
 log=(log+data).slice(-1024*1024)
 dirty=true
}
const timer=task.external?setInterval(flush,300):null
function finish(code,error){
 if(finished)return
 finished=true
 if(error)console.error(error)
 console.log('\n[Script Buttons] Exit: '+(code??'interrupted'))
 if(timer)clearInterval(timer)
 flush()
 put('result',JSON.stringify({code,error}))
 if(task.external){
   if(process.stdin.isTTY){
     console.log('按任意键关闭窗口…')
     process.stdin.setRawMode(true)
     process.stdin.once('data',()=>process.exit())
   }
   return
 }
 const win=process.platform==='win32'
 const shell=cp.spawn(win?(process.env.ComSpec||'cmd.exe'):(process.env.SHELL||'/bin/sh'),win?['/d']:[],{stdio:'inherit'})
 shell.on('error',()=>process.exit(1))
 shell.on('exit',()=>process.exit())
}
process.on('SIGINT',()=>{})
const child=cp.spawn(task.file,task.args,{
  stdio:task.external?['inherit','pipe','pipe']:'inherit',
  env:task.env?{...process.env,...task.env}:process.env,
  windowsVerbatimArguments:task.windowsVerbatimArguments
})
if(task.external){
 for(const [output,destination] of [[child.stdout,process.stdout],[child.stderr,process.stderr]]){
   output.setEncoding('utf8')
   output.on('data',chunk=>display(destination,chunk))
 }
}
child.on('error',err=>finish(null,err.message))
child.on('close',(code,signal)=>finish(code,signal||undefined))
`;
async function prepareRunner(name: string, spec: Launch, external: boolean) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "paseo-buttons-"));
  const cleanup = () => fs.rm(dir, { force: true, recursive: true }).catch(() => {});
  try {
    const script = path.join(dir, "run.cjs");
    await fs.writeFile(script, runner, { mode: 0o600 });
    await fs.writeFile(path.join(dir, "input.json"), JSON.stringify({ ...spec, name, external }), {
      mode: 0o600,
    });
    const start = Date.now();
    return {
      script,
      dir,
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

export async function openTerminal(
  paseo: PaseoApi,
  workspaceId: string,
  cwd: string,
  name: string,
  spec: Launch,
) {
  const prepared = await prepareRunner(name, spec, false);
  try {
    const terminal = await paseo.workspaces.ref(workspaceId).terminals.create({
      name,
      cwd,
      command: process.versions.electron ? "node" : process.execPath,
      args: [prepared.script],
    });
    return { ...prepared, terminal };
  } catch (error) {
    await prepared.cleanup();
    throw error;
  }
}

// The launcher waits for the separate console, while the result file signals the
// earlier script exit. This lets the user read the final output after completion.
export async function openExternalTerminal(cwd: string, name: string, spec: Launch) {
  if (process.platform !== "win32") throw Error("独立终端需要 Windows 主机");
  const prepared = await prepareRunner(name, spec, true);
  try {
    const launcher = spawn(
      process.env.ComSpec || "cmd.exe",
      ["/d", "/v:off", "/s", "/c", 'start "" /wait "%PASEO_RUNNER_NODE%" "%PASEO_RUNNER_FILE%"'],
      {
        cwd,
        windowsHide: true,
        windowsVerbatimArguments: true,
        stdio: "ignore",
        env: {
          ...process.env,
          PASEO_RUNNER_NODE: process.versions.electron ? "node.exe" : process.execPath,
          PASEO_RUNNER_FILE: prepared.script,
        },
      },
    );
    await new Promise<void>((resolve, reject) => {
      launcher.once("error", reject);
      launcher.once("spawn", resolve);
    });
    launcher.unref();
    return {
      cleanup: prepared.cleanup,
      async stop() {
        if (
          launcher.pid &&
          launcher.exitCode === null &&
          launcher.signalCode === null &&
          !(await prepared.result())
        )
          await terminate(launcher.pid);
      },
      async poll() {
        const result = await prepared.result();
        const text = await fs.readFile(path.join(prepared.dir, "output"), "utf8").catch(() => "");
        if (!result && (launcher.exitCode !== null || launcher.signalCode !== null)) {
          return {
            text,
            result: (await prepared.result()) ?? {
              code: null,
              error: "独立终端已关闭，未收到脚本退出码",
            },
          };
        }
        return { result, text };
      },
    };
  } catch (error) {
    await prepared.cleanup();
    throw error;
  }
}
