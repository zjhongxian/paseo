import { useState, useEffect, useMemo, useCallback } from "react";
import { View } from "react-native";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { browse, ButtonSchema, type Button } from "../shared/contracts.js";
import { choices, glyph } from "./icons.js";
import { errorText } from "./toolbar.js";
import { Palette, Action, Field, Label, Row, useColors, useHandler } from "./ui.js";
const pair = { flexDirection: "row", alignItems: "flex-end", gap: 10 } as const;
const fill = { flex: 1 };
const section = { gap: 8 };
const filesStyle = { gap: 6 };
export function Editor({
  workspaceId,
  pickWorkspaceFile,
  initial,
  save,
  close,
  busy,
  problem,
  gitPath,
  back,
}: {
  workspaceId: string;
  pickWorkspaceFile?: PluginWorkspacePanelProps["pickWorkspaceFile"];
  initial: Button;
  save: (b: Button, choice?: "local" | "project") => void;
  close: () => void;
  busy: boolean;
  problem: string;
  gitPath: string;
  back: () => void;
}) {
  const c = useColors();
  const [picker, setPicker] = useState<"icon" | "file" | null>(null);
  const [label, setLabel] = useState(initial.label),
    [icon, setIcon] = useState(initial.icon);
  const [mode, setMode] = useState(initial.mode);
  const [kind, setKind] = useState(initial.action.type);
  const [file, setFile] = useState(initial.action.type === "file" ? initial.action.path : "");
  const [args, setArgs] = useState(
    initial.action.type === "file" ? initial.action.args.join("\n") : "",
  );
  const [text, setText] = useState(initial.action.type === "command" ? initial.action.text : "");
  const [error, setError] = useState("");
  const submit = useHandler((choice?: "local" | "project") => {
    const draft = ButtonSchema.safeParse({
      id: initial.id,
      label,
      icon,
      mode,
      action:
        kind === "file"
          ? { type: kind, path: file, args: args === "" ? [] : args.split(/\r?\n/) }
          : { type: kind, text },
    });
    if (!draft.success) {
      setError("请填写显示文字（最多 80 字）和有效的文件路径或单行命令。");
      return;
    }
    setError("");
    save(draft.data, choice);
  });
  const cancel = useHandler(() => {
    if (busy) return;
    if (gitPath) back();
    else if (picker) setPicker(null);
    else close();
  });
  const preview = useMemo(
    () => ({ backgroundColor: c.surface2, borderRadius: 9, padding: 13 }),
    [c],
  );
  const onOpenChange = useHandler((v: boolean) => {
    if (!v) cancel();
  });
  const pickIcon = useCallback(() => setPicker("icon"), []);
  const [browsing, setBrowsing] = useState(false);
  const pickFile = useHandler(async () => {
    if (browsing || busy) return;
    if (!pickWorkspaceFile) {
      setPicker("file");
      return;
    }
    setBrowsing(true);
    try {
      const result = await pickWorkspaceFile({
        title: "选择脚本、程序或快捷方式",
        allowExternalPrograms: true,
        filters: [
          {
            name: "脚本、程序和快捷方式",
            extensions: ["cmd", "bat", "ps1", "sh", "bash", "js", "cjs", "mjs", "py", "exe", "lnk"],
          },
          { name: "Windows 程序", extensions: ["exe"] },
          { name: "Windows 快捷方式", extensions: ["lnk"] },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      if (result.kind === "cancelled") return;
      if (result.kind === "outside") {
        setError("请选择项目内的文件，或本机的 EXE 程序、LNK 快捷方式。");
        return;
      }
      setFile(result.path);
      setError("");
    } catch (e) {
      setError("无法打开系统文件选择窗口：" + errorText(e));
    } finally {
      setBrowsing(false);
    }
  });
  const useFile = useCallback(() => setKind("file"), []);
  const useCommand = useCallback(() => setKind("command"), []);
  const background = useCallback(() => setMode("background"), []);
  const terminal = useCallback(() => setMode("terminal"), []);
  const selectFile = useCallback((p: string) => {
    setFile(p);
    setPicker(null);
  }, []);
  const commit = useHandler(() => submit());
  const iconChoices = useMemo(
    () =>
      choices.map((x) => ({
        id: x.id,
        title: x.title,
        icon: x.icon,
        select: () => {
          setIcon(x.id);
          setPicker(null);
        },
      })),
    [],
  );
  let title = initial.label ? "编辑脚本按钮" : "新增脚本按钮";
  if (gitPath) title = "保护本地配置";
  else if (picker === "icon") title = "选择图标";
  else if (picker === "file") title = "选择脚本、程序或快捷方式";
  function body() {
    if (gitPath) return <GitChoice path={gitPath} busy={busy} submit={submit} cancel={cancel} />;
    if (picker === "icon")
      return (
        <>
          <Row>
            {iconChoices.map((x) => {
              return (
                <Action
                  key={x.id}
                  icon={x.icon}
                  text={x.title}
                  selected={icon === x.id}
                  onPress={x.select}
                />
              );
            })}
          </Row>
          <Action text="取消" onPress={cancel} />
        </>
      );
    if (picker === "file")
      return <FilePicker workspaceId={workspaceId} onSelect={selectFile} cancel={cancel} />;
    return (
      <>
        <View style={pair}>
          <Action icon={glyph(icon)} text="图标" access="选择图标" onPress={pickIcon} />
          <View style={fill}>
            <Field title="显示文字" value={label} onChange={setLabel} placeholder="例如 Debug" />
          </View>
        </View>
        <Row>
          <Action
            text="脚本 / EXE / 快捷方式"
            icon="FileCode"
            selected={kind === "file"}
            onPress={useFile}
          />
          <Action
            text="直接输入命令"
            icon="Terminal"
            selected={kind === "command"}
            onPress={useCommand}
          />
        </Row>
        {kind === "file" ? (
          <>
            <View style={pair}>
              <View style={fill}>
                <Field
                  title="文件路径"
                  value={file}
                  onChange={setFile}
                  placeholder="build-debug.cmd"
                />
              </View>
              <Action text="浏览" onPress={pickFile} disabled={busy || browsing} />
            </View>
            {/^[a-z]:[\\/]/i.test(file) && (
              <Label muted>已使用本机绝对路径，切换工作区后仍会打开同一个文件。</Label>
            )}
            <Field
              title={
                /\.lnk$/i.test(file)
                  ? "追加参数（保留快捷方式已有参数，每行一个）"
                  : "参数（可选，每行一个）"
              }
              value={args}
              multi
              onChange={setArgs}
              placeholder={/\.(exe|lnk)$/i.test(file) ? "可留空" : "--no-pause"}
            />
          </>
        ) : (
          <Field title="命令" value={text} onChange={setText} placeholder="npm run dev" />
        )}
        <View style={section}>
          <Label>运行方式</Label>
          <Row>
            <Action text="后台运行" selected={mode === "background"} onPress={background} />
            <Action text="内置终端" selected={mode === "terminal"} onPress={terminal} />
          </Row>
          <Label muted>
            {mode === "terminal"
              ? "打开当前工作区的终端，可交互输入。"
              : "留在当前页面，结束后提示结果。"}
          </Label>
        </View>
        <View style={preview}>
          <Row>
            <Label muted>按钮预览</Label>
            <Icon icon={glyph(icon)} size={16} />
            <Label>{label || "未命名"}</Label>
          </Row>
        </View>
        <Row spread>
          <Action text="取消" onPress={cancel} disabled={busy} />
          <Action primary text={busy ? "保存中…" : "保存"} onPress={commit} disabled={busy} />
        </Row>
      </>
    );
  }
  return (
    <Modal open title={title} onOpenChange={onOpenChange}>
      <Modal.Content>
        <Palette.Provider value={c}>
          {body()}
          {error || problem ? <Label danger>{error || problem}</Label> : null}
        </Palette.Provider>
      </Modal.Content>
    </Modal>
  );
}
export function GitChoice({
  path,
  busy,
  submit,
  cancel,
}: {
  path: string;
  busy: boolean;
  submit: (c: "local" | "project") => void;
  cancel: () => void;
}) {
  const local = useHandler(() => submit("local")),
    project = useHandler(() => submit("project"));
  return (
    <>
      <Label>Git 尚未忽略 {path}。请选择保存前添加哪条规则。</Label>
      <Label muted>
        仅本地忽略会写入此仓库的 info/exclude。修改项目 .gitignore 后，团队可以提交该规则。
      </Label>
      <Action text="仅在本地忽略" primary disabled={busy} onPress={local} />
      <Action text="修改项目 .gitignore" disabled={busy} onPress={project} />
      <Action text="取消保存" disabled={busy} onPress={cancel} />
    </>
  );
}
function FilePicker({
  workspaceId,
  onSelect,
  cancel,
}: {
  workspaceId: string;
  onSelect: (s: string) => void;
  cancel: () => void;
}) {
  const load = useRpc(browse);
  const [dir, setDir] = useState(""),
    [query, setQuery] = useState(""),
    [error, setError] = useState("");
  const [files, setFiles] = useState<Awaited<ReturnType<typeof load>> | null>(null);
  const [count, setCount] = useState(60);
  useEffect(() => {
    let current = true;
    setFiles(null);
    setError("");
    setQuery("");
    setCount(60);
    load({ workspaceId, dir })
      .then((list) => {
        if (current) setFiles(list);
        return;
      })
      .catch((e) => {
        if (current) setError(errorText(e));
      });
    return () => {
      current = false;
    };
  }, [dir, load, workspaceId]);
  const up = useCallback(() => setDir((d) => d.split("/").slice(0, -1).join("/")), []),
    more = useCallback(() => setCount((n) => n + 60), []);
  const matches = useMemo(
    () => files?.filter((f) => f.name.toLowerCase().includes(query.toLowerCase())),
    [files, query],
  );
  const visible = useMemo(
    () =>
      matches?.slice(0, count).map((item) => {
        const value = dir ? dir + "/" + item.name : item.name;
        return {
          name: item.name,
          dir: item.dir,
          value,
          select: () => (item.dir ? setDir(value) : onSelect(value)),
        };
      }),
    [matches, count, dir, onSelect],
  );
  return (
    <>
      <Row spread>
        <Action text="上一级" disabled={!dir} onPress={up} />
        <Action text="取消" onPress={cancel} />
      </Row>
      <Label muted>工作区 / {dir}</Label>
      <Field title="筛选文件和目录" value={query} onChange={setQuery} />
      {error && <Label danger>{error}</Label>}
      {!error && !matches && <Label>读取中…</Label>}
      {matches?.length === 0 && <Label muted>没有匹配的文件</Label>}
      <View style={filesStyle}>
        {visible?.map((item) => {
          return (
            <Action
              key={item.value}
              text={item.name}
              icon={item.dir ? "Folder" : "File"}
              onPress={item.select}
            />
          );
        })}
      </View>
      {matches && matches.length > count ? <Action text="显示更多" onPress={more} /> : null}
    </>
  );
}
