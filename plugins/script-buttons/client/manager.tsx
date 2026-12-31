import { useMemo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { useRpc, useSubscription, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import {
  read,
  save,
  act,
  stop,
  logs,
  active,
  states,
  modeNames,
  type Run,
  type Button,
  type Snapshot,
} from "../shared/contracts.js";
import { Editor, GitChoice } from "./editor.js";
import { glyph } from "./icons.js";
import { Palette, Action, Label, Row, useColors, useHandler } from "./ui.js";
import { errorText, revealTerminal, type Toolbar, type Hint } from "./toolbar.js";
function describe(b: Button) {
  if (b.action.type === "folder") return b.action.path;
  return b.action.type === "file"
    ? [b.action.path, ...b.action.args.map((a) => JSON.stringify(a))].join(" ")
    : b.action.text;
}
function blank(): Button {
  return {
    id: "b-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 9),
    label: "",
    icon: "hammer-blue",
    mode: "open",
    action: { type: "file", path: "", args: [] },
  };
}
const contentStyle = { width: "100%", maxWidth: 850, alignSelf: "center", gap: 15 } as const;
interface Draft {
  revision: string;
  buttons: Button[];
  button?: Button;
  remove?: Button;
}
export function Manager({ props, bar }: { props: PluginWorkspacePanelProps<Hint>; bar: Toolbar }) {
  const ws = props.workspaceId;
  const state = useSyncExternalStore(bar.subscribe, () => bar.data.get(ws));
  const [data, set] = useState<Snapshot>();
  const [draft, edit] = useState<Draft>();
  const [hint, show] = useState<Hint>(props.params);
  const [busy, wait] = useState(false),
    [problem, report] = useState(props.params.error ?? ""),
    [gitPath, choose] = useState("");
  const c = props.theme.colors;
  const fetch = useRpc(read),
    commit = useRpc(save),
    launch = useRpc(act);
  const lastOpen = useRef(props.revision);
  useEffect(() => {
    if (lastOpen.current !== props.revision) {
      lastOpen.current = props.revision;
      show(props.params);
      report(props.params.error || "");
    }
  }, [props.revision, props.params]);
  useEffect(() => {
    if (state) set(state);
  }, [state]);
  useEffect(() => {
    let live = true;
    fetch({ workspaceId: ws })
      .then((s) => {
        if (live) set(s);
        return;
      })
      .catch((e) => {
        if (live) report(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [fetch, ws]);
  useEffect(() => {
    props.tab.setModified(!!draft?.button);
  }, [draft?.button, props.tab]);
  const close = useHandler(() => {
    edit(undefined);
    choose("");
    report("");
  });
  async function persist(d: Draft, b?: Button, choice?: "local" | "project") {
    if (busy) return;
    wait(true);
    report("");
    const buttons = d.buttons.slice();
    if (b) {
      const index = buttons.findIndex((x) => x.id === b.id);
      if (index < 0) buttons.push(b);
      else buttons[index] = b;
    }
    try {
      const out = await commit({
        workspaceId: ws,
        revision: d.revision,
        config: { version: 1, buttons },
        choice,
        edited: b?.id,
      });
      if (out.kind === "choose") {
        edit(d);
        choose(out.path);
      } else {
        set(out.data);
        close();
      }
    } catch (e) {
      report(errorText(e));
    } finally {
      wait(false);
    }
  }
  const review = data?.buttons.find((b) => b.id === hint.review);
  const run = data?.runs.find((r) => r.runId === hint.runId);
  const open = useHandler((h: Hint) => {
    report("");
    show(h);
  });
  const request = useHandler(async (b: Button, restart?: string, confirm: boolean = false) => {
    if (!data || busy) return;
    wait(true);
    report("");
    try {
      const result = await launch({
        workspaceId: ws,
        id: b.id,
        revision: confirm ? (hint.version ?? "") : data.revision,
        restart,
        confirm,
      });
      if (result.kind === "review") open({ review: b.id, version: data.revision, restart });
      else {
        const r = result.run;
        set((prev) =>
          prev ? { ...prev, runs: [...prev.runs.filter((x) => x.id !== r.id), r] } : prev,
        );
        if (r.mode === "open" && r.state === "success") {
          open({});
        } else if (r.terminalId && result.kind === "started" && active(r)) {
          open({});
          revealTerminal(bar.client, ws, r);
        } else open({ runId: r.runId });
      }
    } catch (e) {
      report(errorText(e));
    } finally {
      wait(false);
    }
  });
  const move = useHandler((index: number, by: number) => {
    if (!data) return;
    const buttons = [...data.buttons];
    const [entry] = buttons.splice(index, 1);
    buttons.splice(index + by, 0, entry);
    void persist({ buttons, revision: data.revision });
  });
  const blocked = busy || !!data?.error || !data;
  const reload = useHandler(() => {
    report("");
    fetch({ workspaceId: ws })
      .then(set)
      .catch((e) => report(errorText(e)));
  });
  const newButton = useHandler(() => {
    if (data) {
      close();
      edit({ ...data, button: blank() });
    }
  });
  const goBack = useHandler(() => {
    choose("");
    report("");
  });
  const saveDraft = useHandler((b: Button, choice?: "local" | "project") => {
    if (draft) void persist(draft, b, choice);
  });
  const confirmRemoval = useHandler(() => {
    if (draft) void persist(draft);
  });
  const saveChoice = useHandler((choice: "local" | "project") => {
    if (draft) void persist(draft, undefined, choice);
  });
  const dismiss = useHandler((v: boolean) => {
    if (!v && !busy) close();
  });
  const cancelReview = useHandler(() => open({}));
  const dismissReview = useHandler((v: boolean) => {
    if (!v) open({});
  });
  const confirmReview = useHandler(() => {
    if (review) void request(review, hint.restart, true);
  });
  const restart = useHandler(() => {
    const b = data?.buttons.find((x) => x.id === run?.id);
    if (b) void request(b, run?.runId);
  });
  const styles = useMemo(
    () => ({
      page: { flex: 1, backgroundColor: c.surface0 },
      padding: { padding: props.layout.compact ? 14 : 24 },
      empty: { borderRadius: 12, borderWidth: 1, borderColor: c.border, padding: 22, gap: 6 },
      item: {
        borderRadius: 12,
        borderWidth: 1,
        borderColor: c.border,
        padding: 14,
        gap: 11,
        backgroundColor: c.surface1,
      },
      cmd: { fontFamily: "monospace", fontSize: 13, color: c.foregroundMuted },
    }),
    [c, props.layout.compact],
  );
  const rows = useMemo(
    () =>
      data?.buttons.map((b, i) => {
        const r = data.runs.find((x) => x.id === b.id);
        return {
          b,
          r,
          i,
          last: i === data.buttons.length - 1,
          up: () => move(i, -1),
          down: () => move(i, 1),
          modify: () => {
            close();
            edit({ ...data, button: b });
          },
          remove: () => {
            close();
            edit({
              buttons: data.buttons.filter((x) => x.id !== b.id),
              revision: data.revision,
              remove: b,
            });
          },
          details: () => {
            if (r) open({ runId: r.runId });
          },
          execute: () => void request(b),
        };
      }),
    [data, move, close, open, request],
  );
  function list() {
    return (
      <ScrollView style={styles.page} contentContainerStyle={styles.padding}>
        <View style={contentStyle}>
          <Row spread>
            <Label large>脚本按钮</Label>
            <Row>
              <Action text="" access="刷新" icon="RefreshCw" onPress={reload} />
              <Action text="新增按钮" icon="Plus" primary disabled={blocked} onPress={newButton} />
            </Row>
          </Row>
          <Label muted>{data ? "项目目录  " + data.root : "正在读取项目…"}</Label>
          {data && data.cwd !== data.root ? <Label muted>执行目录 {data.cwd}</Label> : null}
          {data?.error || problem ? <Label danger>{data?.error || problem}</Label> : null}
          {data && !data.error && !data.buttons.length ? (
            <View style={styles.empty}>
              <Label>为这个项目添加第一个按钮</Label>
              <Label muted>
                打开文件或文件夹、执行脚本或命令，保存后即可从工作区标题栏一键使用。
              </Label>
            </View>
          ) : null}
          {rows?.map((row) => {
            const { b, r, i } = row;
            return (
              <View key={b.id} style={styles.item}>
                <Row spread>
                  <Row>
                    <Icon icon={glyph(b.icon, r)} size={19} />
                    <Label>{b.label}</Label>
                  </Row>
                  <Label muted>
                    {b.action.type === "folder" ? "打开文件夹" : modeNames[b.mode]}
                    {r ? "  ·  " + states[r.state] : ""}
                  </Label>
                </Row>
                <Text selectable numberOfLines={3} style={styles.cmd}>
                  {describe(b)}
                </Text>
                <Row spread>
                  <Row>
                    <Action
                      text=""
                      access={"上移 " + b.label}
                      icon="ArrowUp"
                      disabled={busy || !i}
                      onPress={row.up}
                    />
                    <Action
                      text=""
                      access={"下移 " + b.label}
                      icon="ArrowDown"
                      disabled={busy || row.last}
                      onPress={row.down}
                    />
                    <Action text="编辑" disabled={busy} onPress={row.modify} />
                    <Action text="删除" danger disabled={busy || active(r)} onPress={row.remove} />
                  </Row>
                  <Row>
                    {r ? (
                      <Action text={active(r) ? "运行详情" : "查看日志"} onPress={row.details} />
                    ) : null}
                    {!active(r) ? (
                      <Action
                        text={b.mode === "open" ? "打开" : "运行"}
                        icon={b.mode === "open" ? "ExternalLink" : "Play"}
                        disabled={busy}
                        onPress={row.execute}
                      />
                    ) : null}
                  </Row>
                </Row>
              </View>
            );
          })}
          <Label muted>同一项目共享配置，脚本在当前工作区运行。不同按钮可同时执行。</Label>
        </View>
      </ScrollView>
    );
  }
  function dialog() {
    if (draft?.button)
      return (
        <Editor
          key={draft.button.id}
          workspaceId={ws}
          pickWorkspaceFile={props.pickWorkspaceFile}
          externalTerminal={data?.externalTerminal ?? false}
          initial={draft.button}
          busy={busy}
          problem={problem}
          gitPath={gitPath}
          close={close}
          back={goBack}
          save={saveDraft}
        />
      );
    if (draft)
      return (
        <Modal open title={gitPath ? "保护本地配置" : "删除按钮"} onOpenChange={dismiss}>
          <Modal.Content>
            <Palette.Provider value={c}>
              {gitPath ? (
                <GitChoice path={gitPath} submit={saveChoice} busy={busy} cancel={close} />
              ) : (
                <>
                  <Label>从此项目删除「{draft.remove?.label}」？原文件会保留。</Label>
                  <Row spread>
                    <Action text="取消" onPress={close} disabled={busy} />
                    <Action text="确认删除" danger disabled={busy} onPress={confirmRemoval} />
                  </Row>
                </>
              )}
              {problem ? <Label danger>{problem}</Label> : null}
            </Palette.Provider>
          </Modal.Content>
        </Modal>
      );
    if (hint.review && data)
      return (
        <Modal open title="确认按钮操作" onOpenChange={dismissReview}>
          <Modal.Content>
            <Palette.Provider value={c}>
              {review && hint.version === data.revision ? (
                <>
                  <Label>此按钮来自已有文件或已被修改。请核对主机、工作目录和执行内容。</Label>
                  <Label muted>
                    {props.host.label} · {data.cwd}
                  </Label>
                  <Label>
                    {review.label} ·{" "}
                    {review.action.type === "folder" ? "打开文件夹" : modeNames[review.mode]}　
                    {describe(review)}
                  </Label>
                  <Row spread>
                    <Action text="取消" onPress={cancelReview} />
                    <Action
                      primary
                      text={review.mode === "open" ? "信任并打开" : "信任并运行"}
                      disabled={busy}
                      onPress={confirmReview}
                    />
                  </Row>
                </>
              ) : (
                <>
                  <Label>配置已改变，请重新点击按钮。</Label>
                  <Action text="返回" onPress={cancelReview} />
                </>
              )}
              {problem ? <Label danger>{problem}</Label> : null}
            </Palette.Provider>
          </Modal.Content>
        </Modal>
      );
    if (run)
      return (
        <Details
          key={run.runId}
          ws={ws}
          run={run}
          bar={bar}
          busy={busy}
          problem={problem}
          close={cancelReview}
          restart={restart}
        />
      );
    return null;
  }
  return (
    <Palette.Provider value={c}>
      {list()}
      {dialog()}
    </Palette.Provider>
  );
}
const padding = { padding: 12 };
function Details({
  ws,
  run,
  bar,
  busy,
  problem,
  close,
  restart,
}: {
  ws: string;
  run: Run;
  bar: Toolbar;
  busy: boolean;
  problem: string;
  close: () => void;
  restart: () => void;
}) {
  const c = useColors(),
    halt = useRpc(stop);
  const [log, setLog] = useState(""),
    [cut, setCut] = useState(false),
    [error, setError] = useState("");
  const [info, setInfo] = useState(run),
    [waiting, setWait] = useState(false);
  const output = useRef<import("react-native").ScrollView>(null);
  const follow = useRef(true);
  const connection = useSubscription(logs, { workspaceId: ws, runId: run.runId }, (event) => {
    setInfo(event.run);
    setCut(event.truncated);
    setLog((old) => (event.reset ? "" : old) + event.text);
  });
  const end = useHandler(async () => {
    setError("");
    setWait(true);
    try {
      setInfo(await halt({ workspaceId: ws, runId: run.runId }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setWait(false);
    }
  });
  const disabled = waiting || busy || info.state === "starting" || info.state === "stopping";
  const onOpenChange = useHandler((v: boolean) => {
    if (!v) close();
  });
  const onScroll = useHandler(
    (e: import("react-native").NativeSyntheticEvent<import("react-native").NativeScrollEvent>) => {
      const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
      follow.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 48;
    },
  );
  const scrollToEnd = useHandler(() => {
    if (follow.current) output.current?.scrollToEnd({ animated: false });
  });
  const terminal = useHandler(() => {
    close();
    revealTerminal(bar.client, ws, info);
  });
  const styles = useMemo(
    () => ({
      scroll: { height: 240, flexGrow: 0, backgroundColor: c.surface2, borderRadius: 9 },
      text: { color: c.foreground, fontFamily: "monospace", fontSize: 12, lineHeight: 18 },
    }),
    [c],
  );
  const statusIcon = useMemo(() => {
    if (info.state === "success") return { name: "CircleCheck", color: c.statusSuccess };
    if (info.state === "failed") return { name: "CircleAlert", color: c.statusDanger };
    return { name: "Clock", color: c.foregroundMuted };
  }, [c, info.state]);
  const issue =
    error ||
    problem ||
    info.error ||
    (connection.status === "error" ? connection.error.message : "");
  return (
    <Modal open title={run.label + " · 运行详情"} onOpenChange={onOpenChange}>
      <Modal.Content>
        <Palette.Provider value={c}>
          <Row spread>
            <Row>
              <Icon name={statusIcon.name} color={statusIcon.color} size={16} />
              <Label>
                {states[info.state]}
                {info.mode !== "open" && info.exit != null ? " · 退出码 " + info.exit : ""}
              </Label>
            </Row>
            <Label muted>{new Date(info.started).toLocaleTimeString()}</Label>
          </Row>
          {cut ? <Label muted>仅保留最近的输出</Label> : null}
          <ScrollView
            ref={output}
            onScroll={onScroll}
            scrollEventThrottle={100}
            onContentSizeChange={scrollToEnd}
            style={styles.scroll}
            contentContainerStyle={padding}
          >
            <Text selectable style={styles.text}>
              {log || (active(info) ? "等待输出…" : "没有输出")}
            </Text>
          </ScrollView>
          {issue ? <Label danger>{issue}</Label> : null}
          <Row spread>
            <Action text="关闭" onPress={close} />
            {info.terminalId && active(info) ? <Action text="查看终端" onPress={terminal} /> : null}
            {active(info) ? <Action text="停止" danger disabled={disabled} onPress={end} /> : null}
            <Action
              text={info.mode === "open" ? "再次打开" : "重新运行"}
              primary
              disabled={disabled}
              onPress={restart}
            />
          </Row>
        </Palette.Provider>
      </Modal.Content>
    </Modal>
  );
}
