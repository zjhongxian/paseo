import { useState, useEffect, useMemo, useCallback } from "react";
import { View } from "react-native";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import {
  browse,
  ButtonSchema,
  type Button,
  isScript,
  scriptExtensions,
} from "../shared/contracts.js";
import { choices, glyph } from "./icons.js";
import { errorText } from "./toolbar.js";
import { Palette, Action, Field, Label, Row, useColors, useHandler } from "./ui.js";
const pair = { flexDirection: "row", alignItems: "flex-end", gap: 10 } as const;
const fill = { flex: 1 };
const section = { gap: 8 };
type Kind = "open" | "folder" | "file" | "command";
function initialKind(button: Button): Kind {
  if (button.action.type !== "file") return button.action.type;
  return button.mode === "open" ? "open" : "file";
}
function existingValues(initial: Button) {
  const { mode, action } = initial;
  const entry = action.type === "file" ? action : undefined;
  return {
    file: mode === "open" ? (entry?.path ?? "") : "",
    script: mode !== "open" ? (entry?.path ?? "") : "",
    args: mode !== "open" ? (entry?.args.join("\n") ?? "") : "",
    legacyArgs: mode === "open" ? (entry?.args ?? []) : [],
    folder: action.type === "folder" ? action.path : "",
    text: action.type === "command" ? action.text : "",
  };
}
const placeholder = {
  folder: "例如 build 或 .",
  file: "build-debug.cmd",
  open: "例如 MyGame.uproject",
};
const pickerTitles = {
  open: "选择要打开的文件",
  folder: "选择要打开的文件夹",
  file: "选择脚本文件",
  command: "",
};
const approvalHint = "仅支持脚本文件，EXE 和快捷方式请使用“打开文件”。";
const runDescriptions = {
  terminal: "打开当前工作区的终端，可交互输入。",
  background: "留在当前页面，结束后提示结果。",
  external: "在主机的独立终端窗口显示进度，执行结束后按任意键关闭。",
};
const filesStyle = { gap: 6 };
export function Editor({
  workspaceId,
  pickWorkspaceFile,
  externalTerminal,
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
  externalTerminal: boolean;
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
  const [kind, setKind] = useState<Kind>(initialKind(initial));
  const [scriptMode, setScriptMode] = useState<Exclude<Button["mode"], "open">>(
    initial.mode === "open" ? "background" : initial.mode,
  );
  const [commandMode, setCommandMode] = useState<"background" | "terminal">(
    initial.mode === "terminal" ? "terminal" : "background",
  );
  const mode = kind === "command" ? commandMode : scriptMode;
  const opening = kind === "open" || kind === "folder";
  const initialValues = useMemo(() => existingValues(initial), [initial]);
  const [file, setFile] = useState(initialValues.file),
    [script, setScript] = useState(initialValues.script);
  const [folder, setFolder] = useState(initialValues.folder),
    [args, setArgs] = useState(initialValues.args),
    [text, setText] = useState(initialValues.text);
  const [error, setError] = useState("");
  const legacyArgs = file === initialValues.file ? initialValues.legacyArgs : [];
  const paths = { open: file, folder, file: script, command: "" };
  const setters = { open: setFile, folder: setFolder, file: setScript, command: setText };
  const selectedPath = paths[kind];
  const changePath = setters[kind];
  function action(): Button["action"] {
    if (kind === "folder") return { type: "folder", path: folder };
    if (kind === "command") return { type: "command", text };
    if (kind === "open") return { type: "file", path: file, args: legacyArgs };
    return { type: "file", path: script, args: args === "" ? [] : args.split(/\r?\n/) };
  }
  const submit = useHandler((choice?: "local" | "project") => {
    if (kind === "file" && !isScript(script)) {
      setError(approvalHint);
      return;
    }
    const draft = ButtonSchema.safeParse({
      id: initial.id,
      label,
      icon,
      mode: opening ? "open" : mode,
      action: action(),
    });
    if (!draft.success) {
      setError("请填写显示文字（最多 80 字）和有效的路径或单行命令。");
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
  const pickerTitle = pickerTitles[kind];
  const selectFile = useHandler((value: string) => {
    if (kind === "file" && !isScript(value)) {
      setError(approvalHint);
      return;
    }
    changePath(value);
    setError("");
    setPicker(null);
  });
  const pickFile = useHandler(async () => {
    if (browsing || busy) return;
    if (!pickWorkspaceFile) {
      setPicker("file");
      return;
    }
    setBrowsing(true);
    try {
      const result = await pickWorkspaceFile({
        title: pickerTitle,
        directory: kind === "folder",
        allowExternalFiles: opening,
        filters: opening
          ? [{ name: "所有文件", extensions: ["*"] }]
          : [{ name: "脚本文件", extensions: scriptExtensions }],
      });
      if (result.kind === "selected") selectFile(result.path);
      if (result.kind === "outside")
        setError(opening ? "无法选择此路径，请检查文件位置。" : "请选择项目或工作区内的脚本。");
    } catch (e) {
      setError("无法打开系统选择窗口：" + errorText(e));
    } finally {
      setBrowsing(false);
    }
  });
  const selectKind = useCallback((next: Kind) => {
    setError("");
    setKind(next);
  }, []);
  const useDefaultApp = useCallback(() => selectKind("open"), [selectKind]);
  const useFolder = useCallback(() => selectKind("folder"), [selectKind]);
  const useFile = useCallback(() => selectKind("file"), [selectKind]);
  const useCommand = useCallback(() => selectKind("command"), [selectKind]);
  const setMode = kind === "command" ? setCommandMode : setScriptMode;
  const background = useCallback(() => setMode("background"), [setMode]);
  const terminal = useCallback(() => setMode("terminal"), [setMode]);
  const external = useCallback(() => setScriptMode("external"), []);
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
  else if (picker === "file") title = pickerTitle;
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
      return (
        <FilePicker kind={kind} workspaceId={workspaceId} onSelect={selectFile} cancel={cancel} />
      );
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
            text="打开文件"
            icon="ExternalLink"
            selected={kind === "open"}
            onPress={useDefaultApp}
          />
          <Action
            text="打开文件夹"
            icon="FolderOpen"
            selected={kind === "folder"}
            onPress={useFolder}
          />
          <Action text="执行脚本" icon="FileCode" selected={kind === "file"} onPress={useFile} />
          <Action
            text="执行命令"
            icon="Terminal"
            selected={kind === "command"}
            onPress={useCommand}
          />
        </Row>
        {kind === "command" ? (
          <Field title="命令" value={text} onChange={setText} placeholder="npm run dev" />
        ) : (
          <>
            <View style={pair}>
              <View style={fill}>
                <Field
                  title={kind === "folder" ? "文件夹路径" : "文件路径"}
                  value={selectedPath}
                  onChange={changePath}
                  placeholder={placeholder[kind]}
                />
              </View>
              <Action text="浏览" onPress={pickFile} disabled={busy || browsing} />
            </View>
            {/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(selectedPath) && opening && (
              <Label muted>已使用本机绝对路径，切换工作区后仍指向相同位置。</Label>
            )}
            {kind === "open" && (
              <Label muted>使用项目所在主机的系统默认应用打开，支持任意文件类型。</Label>
            )}
            {kind === "open" && legacyArgs.length > 0 && (
              <Label muted>已保留原按钮参数：{JSON.stringify(legacyArgs)}</Label>
            )}
            {kind === "folder" && (
              <Label muted>用系统文件管理器打开。填写 . 可打开当前工作区根目录。</Label>
            )}
            {kind === "file" && (
              <Field
                title="参数（可选，每行一个）"
                value={args}
                multi
                onChange={setArgs}
                placeholder="--no-pause"
              />
            )}
          </>
        )}
        {!opening && (
          <View style={section}>
            <Label>运行方式</Label>
            <Row>
              <Action text="后台运行" selected={mode === "background"} onPress={background} />
              <Action text="内置终端" selected={mode === "terminal"} onPress={terminal} />
              {kind === "file" && externalTerminal && (
                <Action text="独立终端" selected={mode === "external"} onPress={external} />
              )}
            </Row>
            <Label muted>{runDescriptions[mode]}</Label>
          </View>
        )}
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
  kind,
  workspaceId,
  onSelect,
  cancel,
}: {
  workspaceId: string;
  kind: Kind;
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
  const chooseDirectory = useCallback(() => onSelect(dir || "."), [dir, onSelect]);
  const matches = useMemo(
    () =>
      files?.filter(
        (f) =>
          (f.dir || kind === "open" || (kind === "file" && isScript(f.name))) &&
          f.name.toLowerCase().includes(query.toLowerCase()),
      ),
    [files, query, kind],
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
      {kind === "folder" && (
        <Action
          primary
          text="选择此文件夹"
          disabled={!files || !!error}
          onPress={chooseDirectory}
        />
      )}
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
