/**
 * @vitest-environment jsdom
 */
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import React, { act, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPaneFocusContextValue,
  PaneFocusProvider,
  PaneProvider,
} from "@/panels/pane-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { seedSessionHosts, seedSessionWorkspaces } from "@/test/seed-session";
import { workspaceRef } from "@/workspace/ref";
import { pluginExecutionApprovals } from "../execution-approval";
import { pluginRegistry } from "../registry";
import { pluginWorkspaceLayoutSource } from "../workspace-layout";
import { pluginPanelRegistration } from "./panel";
import { createWorkspaceFilePicker } from "./pick-workspace-file";

describe("native workspace file picker", () => {
  it("selects the project root, nested folders and external directories without file filters", async () => {
    const open = vi
      .fn()
      .mockResolvedValueOnce("E:\\项目")
      .mockResolvedValueOnce("E:\\项目\\build\\输出\\")
      .mockResolvedValueOnce("D:\\外部资料")
      .mockResolvedValueOnce(null);
    const pick = createWorkspaceFilePicker(
      { platform: "win32", dialog: { open } },
      true,
      "E:\\项目",
    )!;
    const options = { directory: true, allowExternalFiles: true };
    await expect(pick(options)).resolves.toEqual({ kind: "selected", path: "." });
    await expect(pick(options)).resolves.toEqual({ kind: "selected", path: "build/输出" });
    await expect(pick(options)).resolves.toEqual({ kind: "selected", path: "D:\\外部资料" });
    await expect(pick(options)).resolves.toEqual({ kind: "cancelled" });
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        directory: true,
        multiple: false,
        defaultPath: "E:\\项目\\",
        filters: undefined,
      }),
    );
  });

  it("falls back to the current worktree when there is no project root", async () => {
    const open = vi.fn().mockResolvedValue("E:\\源码\\Work tree\\scripts\\编译 Debug.cmd");
    const pick = createWorkspaceFilePicker(
      { platform: "win32", dialog: { open } },
      true,
      "e:/源码/Work tree/",
    );
    const filters = [{ name: "Scripts", extensions: ["cmd", "ps1"] }];
    await expect(pick!({ title: "选择脚本文件", filters })).resolves.toEqual({
      kind: "selected",
      path: "scripts/编译 Debug.cmd",
    });
    expect(open).toHaveBeenCalledWith({
      title: "选择脚本文件",
      defaultPath: "e:\\源码\\Work tree\\",
      directory: false,
      multiple: false,
      filters,
    });
  });

  it("always opens at the project root, even after selecting a file in a subfolder", async () => {
    const open = vi
      .fn()
      .mockResolvedValueOnce("E:\\项目\\scripts\\build.cmd")
      .mockResolvedValueOnce("D:\\worktrees\\feature\\start.ps1");
    const pick = createWorkspaceFilePicker(
      { platform: "win32", dialog: { open } },
      true,
      "D:\\worktrees\\feature",
      "E:/项目",
    );
    await expect(pick!()).resolves.toEqual({ kind: "selected", path: "scripts/build.cmd" });
    await expect(pick!()).resolves.toEqual({ kind: "selected", path: "start.ps1" });
    expect(open.mock.calls.map(([options]) => options.defaultPath)).toEqual([
      "E:\\项目\\",
      "E:\\项目\\",
    ]);
  });

  it("keeps project programs relative and only allows external EXE/LNK when requested", async () => {
    const open = vi
      .fn()
      .mockResolvedValueOnce("E:\\项目\\bin\\App.exe")
      .mockResolvedValueOnce("E:\\项目\\启动.LNK")
      .mockResolvedValueOnce("C:\\Program Files\\App.exe")
      .mockResolvedValueOnce("C:\\Program Files\\App.exe")
      .mockResolvedValueOnce("D:\\桌面\\开发工具.lnk")
      .mockResolvedValueOnce("C:\\other\\run.cmd");
    const pick = createWorkspaceFilePicker(
      { platform: "win32", dialog: { open } },
      true,
      "E:\\项目",
    );
    const options = { allowExternalPrograms: true };
    await expect(pick!(options)).resolves.toEqual({ kind: "selected", path: "bin/App.exe" });
    await expect(pick!(options)).resolves.toEqual({ kind: "selected", path: "启动.LNK" });
    await expect(pick!()).resolves.toEqual({ kind: "outside" });
    await expect(pick!(options)).resolves.toEqual({
      kind: "selected",
      path: "C:\\Program Files\\App.exe",
    });
    await expect(pick!(options)).resolves.toEqual({
      kind: "selected",
      path: "D:\\桌面\\开发工具.lnk",
    });
    await expect(pick!(options)).resolves.toEqual({ kind: "outside" });
  });

  it("lets the default app open arbitrary files without an extension allowlist", async () => {
    const open = vi
      .fn()
      .mockResolvedValueOnce("E:\\项目\\Game\\示例.uproject")
      .mockResolvedValueOnce("D:\\其他项目\\A & B.unknown")
      .mockResolvedValueOnce("D:\\其他项目\\README")
      .mockResolvedValueOnce("D:\\其他项目\\README")
      .mockResolvedValueOnce(null);
    const pick = createWorkspaceFilePicker(
      { platform: "win32", dialog: { open } },
      true,
      "E:\\项目",
    )!;
    const options = {
      allowExternalFiles: true,
      filters: [{ name: "所有文件", extensions: ["*"] }],
    };
    await expect(pick(options)).resolves.toEqual({ kind: "selected", path: "Game/示例.uproject" });
    await expect(pick(options)).resolves.toEqual({
      kind: "selected",
      path: "D:\\其他项目\\A & B.unknown",
    });
    await expect(pick(options)).resolves.toEqual({
      kind: "selected",
      path: "D:\\其他项目\\README",
    });
    await expect(pick()).resolves.toEqual({ kind: "outside" });
    await expect(pick(options)).resolves.toEqual({ kind: "cancelled" });
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "E:\\项目\\", filters: options.filters }),
    );
  });

  it("distinguishes cancellation from a selection outside the workspace", async () => {
    const open = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("C:\\repo-other\\build.cmd")
      .mockResolvedValueOnce("C:\\repo\\..\\outside.cmd")
      .mockResolvedValueOnce("D:\\repo\\build.cmd");
    const pick = createWorkspaceFilePicker(
      { platform: "win32", dialog: { open } },
      true,
      "C:\\repo",
    );
    await expect(pick!()).resolves.toEqual({ kind: "cancelled" });
    for (let i = 0; i < 3; i++) await expect(pick!()).resolves.toEqual({ kind: "outside" });
  });

  it("accepts extended-length Windows network paths", async () => {
    const open = vi.fn().mockResolvedValue("\\\\host\\work\\dir\\file.ps1");
    const pick = createWorkspaceFilePicker(
      { platform: "win32", dialog: { open } },
      true,
      "\\\\?\\UNC\\host\\work",
    );
    await expect(pick!()).resolves.toEqual({ kind: "selected", path: "dir/file.ps1" });
  });

  it("does not use a client-side picker on remote hosts or without a Windows dialog", () => {
    const host = { platform: "win32", dialog: { open: vi.fn() } };
    expect(createWorkspaceFilePicker(host, false, "C:\\repo")).toBeUndefined();
    expect(createWorkspaceFilePicker(host, true, null)).toBeUndefined();
    expect(createWorkspaceFilePicker(null, true, "C:\\repo")).toBeUndefined();
    expect(createWorkspaceFilePicker({ platform: "win32" }, true, "C:\\repo")).toBeUndefined();
    expect(
      createWorkspaceFilePicker({ ...host, platform: "linux" }, true, "/repo"),
    ).toBeUndefined();
    expect(host.dialog.open).not.toHaveBeenCalled();
  });
});

const SERVER_ID = "server-panel-test";
const WORKSPACE_ID = "workspace-panel-test";
const WORKSPACE_KEY = `${SERVER_ID}:${WORKSPACE_ID}`;

function createWorkspaceDescriptor(): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id: WORKSPACE_ID,
    projectId: "project-1",
    projectDisplayName: "project",
    projectRootPath: "/repo",
    workspaceDirectory: "/repo",
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    status: "done",
    diffStat: null,
    scripts: [],
    statusEnteredAt: null,
    archivingAt: null,
  };
}

function createAgent(id: string): Agent {
  return {
    serverId: SERVER_ID,
    id,
    workspaceId: WORKSPACE_ID,
    provider: "codex",
    status: "idle",
    createdAt: new Date("2026-04-01T03:00:00.000Z"),
    updatedAt: new Date("2026-04-01T03:00:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-04-01T03:00:00.000Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Test agent",
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    archivedAt: null,
    turn: { phase: "idle", cancellationRequestId: null },
  };
}

const fakeDaemon = {
  observeEvents: () => ({
    ready: Promise.resolve({ subscriptionId: "events" }),
    subscribe: () => () => undefined,
    release: async () => undefined,
  }),
} as unknown as DaemonClient;

vi.mock("@/runtime/host-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/runtime/host-runtime")>();
  return {
    ...actual,
    useHostRuntimeClient: () => fakeDaemon,
  };
});

function installPluginWithBundle(bundleCode: string) {
  pluginExecutionApprovals.setDecision(SERVER_ID, "test-plugin", "approved");
  pluginRegistry.installCatalog(
    SERVER_ID,
    [
      {
        id: "test-plugin",
        requirements: { paseo: ">=0.8.0" },
        clientBundle: bundleCode,
      },
    ],
    { client: fakeDaemon, audio: { play: async () => 0 } },
  );
  const plugin = pluginRegistry.getSnapshot().find((p) => p.id === "test-plugin");
  if (!plugin) throw new Error("Failed to install test-plugin");
  return plugin;
}

describe("PluginPanel params, identity, revision, and tab.state delivery", () => {
  const roots: Root[] = [];
  const containers: HTMLElement[] = [];

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await vi.waitFor(() => expect(useWorkspaceLayoutStore.persist.hasHydrated()).toBe(true));
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
    useWorkspaceLayoutStore.setState({
      layoutMode: "split-panes",
      sheetsByWorkspace: {},
      layoutByWorkspace: {},
      splitSizesByWorkspace: {},
      explorerSidebarPaneIdByWorkspace: {},
      sidePaneIdByWorkspace: {},
      hiddenAgentIdsByWorkspace: {},
      pinnedAgentIdsByWorkspace: {},
      focusRestorationByWorkspace: {},
      panelRevisionByWorkspace: {},
    });
    seedSessionHosts([SERVER_ID]);
    await vi.waitFor(() =>
      expect(useSessionStore.getState().sessions[SERVER_ID]?.hasRestoredCachedDirectory).toBe(true),
    );
    useSessionStore.getState().updateSessionClient(SERVER_ID, fakeDaemon);
    seedSessionWorkspaces(SERVER_ID, new Map([[WORKSPACE_ID, createWorkspaceDescriptor()]]));
  });

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    for (const container of containers.splice(0)) container.remove();
    pluginRegistry.removeHost(SERVER_ID);
    pluginExecutionApprovals.clearHost(SERVER_ID);
    seedSessionHosts([]);
    vi.unstubAllGlobals();
  });

  function mountTab(tabId: string) {
    const container = document.createElement("div");
    containers.push(container);
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    function Harness({ activeTabId }: { activeTabId: string }) {
      const layout = useWorkspaceLayoutStore((s) => s.layoutByWorkspace[WORKSPACE_KEY]);
      const revision = useWorkspaceLayoutStore(
        (s) => s.panelRevisionByWorkspace[WORKSPACE_KEY]?.[activeTabId] ?? 0,
      );
      const tab = layout
        ? collectAllTabs(layout.root).find((candidate) => candidate.tabId === activeTabId)
        : undefined;
      const PanelComponent = pluginPanelRegistration.component;
      const paneValue = useMemo(
        () =>
          tab
            ? {
                workspace: workspaceRef(SERVER_ID, WORKSPACE_ID),
                host: "main" as const,
                tabId: tab.tabId,
                target: tab.target,
                state: tab.state,
                panelRevision: revision,
                openTab: () => {},
                openPreferredTarget: () => {},
                closeCurrentTab: () => {},
                retargetCurrentTab: () => {},
                setCurrentTabState: (nextState: unknown) =>
                  useWorkspaceLayoutStore
                    .getState()
                    .setTabState(WORKSPACE_KEY, tab.tabId, nextState as never),
                openFileInWorkspace: () => {},
                openImportSheet: () => {},
              }
            : null,
        [tab, revision],
      );
      if (!paneValue) return null;
      return (
        <CoreRegistriesProvider>
          <PaneProvider value={paneValue}>
            <PaneFocusProvider
              value={createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true })}
            >
              <PanelComponent />
            </PaneFocusProvider>
          </PaneProvider>
        </CoreRegistriesProvider>
      );
    }

    const render = async () => {
      await act(async () => {
        root.render(<Harness activeTabId={tabId} />);
      });
    };
    return { container, render };
  }

  it("delivers updated params, bumps revision, and preserves tab.state when reusing a tab", async () => {
    const plugin = installPluginWithBundle(`(function(require) {
      const React = require("react");
      const { Text, Pressable } = require("react-native");
      const { z } = require("zod");
      const { useTabState } = require("@getpaseo/plugin/client");
      const stateSchema = z.object({ note: z.string() });
      function DecisionPanel({ params, revision, tab }) {
        const [localCount, setLocalCount] = React.useState(0);
        const [tabState, setTabState] = useTabState(tab, stateSchema, { note: "initial" });
        return React.createElement(
          React.Fragment,
          null,
          React.createElement(Text, { testID: "output" }, \`\${params.decisionId}|\${revision}|\${tabState.note}|\${localCount}\`),
          React.createElement(Pressable, {
            testID: "save-state",
            onPress: () => {
              setLocalCount((n) => n + 1);
              setTabState({ note: "saved-note" });
            },
          })
        );
      }
      return { default: function(client) {
        client.addWorkspacePanel({
          id: "decision",
          title: "Decision",
          icon: "File",
          params: z.object({ decisionId: z.string() }),
          Component: DecisionPanel,
        });
        return function() {};
      }};
    })`);

    const layout = pluginWorkspaceLayoutSource(plugin).layout(WORKSPACE_ID);
    const first = layout.open({ panelId: "decision", params: { decisionId: "D1" } });
    const mounted = mountTab(first.tabId);
    await mounted.render();
    expect(mounted.container.textContent).toBe("D1|1|initial|0");

    // Persist tab state and local state on the mounted instance.
    const button = mounted.container.querySelector('[data-testid="save-state"]');
    expect(button).toBeInstanceOf(HTMLElement);
    await act(async () => {
      (button as HTMLElement).click();
    });
    expect(mounted.container.textContent).toBe("D1|1|saved-note|1");

    await act(async () => {
      layout.open({ panelId: "decision", params: { decisionId: "D2" } });
    });
    expect(mounted.container.textContent).toBe("D2|2|saved-note|1");
  });

  it("delivers host-enforced agentId alongside extra params on addAgentPanel", async () => {
    useSessionStore.getState().setAgents(SERVER_ID, new Map([["a1", createAgent("a1")]]));
    const plugin = installPluginWithBundle(`(function(require) {
      const React = require("react");
      const { Text } = require("react-native");
      const { z } = require("zod");
      function AgentPrPanel({ params, revision }) {
        return React.createElement(Text, null, \`\${params.agentId}|\${params.prNumber}|\${params.commentId ?? "none"}|\${revision}\`);
      }
      return { default: function(client) {
        client.addAgentPanel({
          id: "agent-pr",
          title: "Agent PR",
          icon: "File",
          params: z.object({ prNumber: z.number(), commentId: z.string().optional() }),
          identity: (p) => \`\${p.agentId}:\${p.prNumber}\`,
          Component: AgentPrPanel,
        });
        return function() {};
      }};
    })`);

    const layout = pluginWorkspaceLayoutSource(plugin).layout(WORKSPACE_ID);
    const opened = layout.open({
      panelId: "agent-pr",
      params: { agentId: "a1", prNumber: 7, commentId: "c1" },
    });
    const mounted = mountTab(opened.tabId);
    await mounted.render();
    expect(mounted.container.textContent).toBe("a1|7|c1|1");

    await act(async () => {
      layout.open({
        panelId: "agent-pr",
        params: { agentId: "a1", prNumber: 7, commentId: "c2" },
      });
    });
    expect(mounted.container.textContent).toBe("a1|7|c2|2");
  });

  it("shows unavailable when a restored tab target fails the current params schema", async () => {
    const plugin = installPluginWithBundle(`(function(require) {
      const React = require("react");
      const { Text } = require("react-native");
      return { default: function(client) {
        client.addWorkspacePanel({
          id: "decision",
          title: "Decision",
          icon: "File",
          Component: () => React.createElement(Text, null, "v1-ok"),
        });
        return function() {};
      }};
    })`);

    const layout = pluginWorkspaceLayoutSource(plugin).layout(WORKSPACE_ID);
    const opened = layout.open({ panelId: "decision" });
    const mounted = mountTab(opened.tabId);
    await mounted.render();
    expect(mounted.container.textContent).toBe("v1-ok");

    // Simulate upgrading the plugin to require `decisionId: z.string()` while the old tab remains in layout.
    await act(async () => {
      installPluginWithBundle(`(function(require) {
        const React = require("react");
        const { Text } = require("react-native");
        const { z } = require("zod");
        return { default: function(client) {
          client.addWorkspacePanel({
            id: "decision",
            title: "Decision",
            icon: "File",
            params: z.object({ decisionId: z.string() }),
            Component: ({ params }) => React.createElement(Text, null, params.decisionId.toUpperCase()),
          });
          return function() {};
        }};
      })`);
    });

    expect(mounted.container.textContent).toBe("This plugin panel is unavailable.");
  });

  it("validates and applies schema defaults when rendering a restored tab target", async () => {
    const plugin = installPluginWithBundle(`(function(require) {
      const React = require("react");
      const { Text } = require("react-native");
      return { default: function(client) {
        client.addWorkspacePanel({
          id: "decision",
          title: "Decision",
          icon: "File",
          Component: () => React.createElement(Text, null, "v1-ok"),
        });
        return function() {};
      }};
    })`);

    const layout = pluginWorkspaceLayoutSource(plugin).layout(WORKSPACE_ID);
    const opened = layout.open({ panelId: "decision" });
    const mounted = mountTab(opened.tabId);
    await mounted.render();
    expect(mounted.container.textContent).toBe("v1-ok");

    await act(async () => {
      installPluginWithBundle(`(function(require) {
        const React = require("react");
        const { Text } = require("react-native");
        const { z } = require("zod");
        return { default: function(client) {
          client.addWorkspacePanel({
            id: "decision",
            title: "Decision",
            icon: "File",
            params: z.object({ filter: z.string().default("open") }),
            Component: ({ params }) => React.createElement(Text, null, params.filter),
          });
          return function() {};
        }};
      })`);
    });

    expect(mounted.container.textContent).toBe("open");
  });

  it("renders transforming params schemas once on open without rejecting output values", async () => {
    const plugin = installPluginWithBundle(`(function(require) {
      const React = require("react");
      const { Text } = require("react-native");
      const { z } = require("zod");
      return { default: function(client) {
        client.addWorkspacePanel({
          id: "transform-pr",
          title: "Transform PR",
          icon: "File",
          params: z.object({
            prNumber: z.string().transform(Number),
            label: z.string().transform((value) => value + "!"),
          }),
          identity: (p) => String(p.prNumber),
          Component: ({ params, revision }) =>
            React.createElement(Text, null, \`\${typeof params.prNumber}:\${params.prNumber}|\${params.label}|\${revision}\`),
        });
        return function() {};
      }};
    })`);

    const layout = pluginWorkspaceLayoutSource(plugin).layout(WORKSPACE_ID);
    const opened = layout.open({
      panelId: "transform-pr",
      params: { prNumber: "42", label: "hi" },
    });
    const mounted = mountTab(opened.tabId);
    await mounted.render();
    expect(mounted.container.textContent).toBe("number:42|hi!|1");
    expect(layout.get().tabs.find((tab) => tab.id === opened.tabId)?.params).toEqual({
      prNumber: 42,
      label: "hi!",
    });

    await act(async () => {
      layout.open({
        panelId: "transform-pr",
        params: { prNumber: "042", label: "yo" },
      });
    });
    expect(mounted.container.textContent).toBe("number:42|yo!|2");
  });

  it("reports unexpected params transform errors through SurfaceErrorBoundary", async () => {
    const plugin = installPluginWithBundle(`(function(require) {
      const React = require("react");
      const { Text } = require("react-native");
      return { default: function(client) {
        client.addWorkspacePanel({
          id: "decision",
          title: "Decision",
          icon: "File",
          Component: () => React.createElement(Text, null, "v1-ok"),
        });
        return function() {};
      }};
    })`);

    const layout = pluginWorkspaceLayoutSource(plugin).layout(WORKSPACE_ID);
    const opened = layout.open({ panelId: "decision" });
    const mounted = mountTab(opened.tabId);
    await mounted.render();
    expect(mounted.container.textContent).toBe("v1-ok");

    await act(async () => {
      installPluginWithBundle(`(function(require) {
        const React = require("react");
        const { Text } = require("react-native");
        const { z } = require("zod");
        return { default: function(client) {
          client.addWorkspacePanel({
            id: "decision",
            title: "Decision",
            icon: "File",
            params: z.object({}).transform(() => {
              throw new Error("transform boom");
            }),
            Component: () => React.createElement(Text, null, "never"),
          });
          return function() {};
        }};
      })`);
    });

    expect(mounted.container.textContent).toBe("Plugin failed: transform boom");
  });
});
