import {
  AdaptiveWorkspaceChrome,
  type WorkspaceCompactHeaderTabs,
} from "@/screens/workspace/adaptive-workspace-chrome";
import { useWorkspaceTabDrag } from "./workspace-tab-drag-context";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useStableEvent } from "@/hooks/use-stable-event";
import { View, type LayoutChangeEvent } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { ResizeHandle } from "@/components/resize-handle";
import { RetainedPanel } from "@/components/retained-panel";
import {
  hasMultipleVisiblePanes,
  resolveEffectiveMaximizedPaneId,
  resolveSplitContainerRoot,
  splitNodeContainsPane,
} from "@/components/split-container-focus";
import { shouldFocusPaneFromEventTarget } from "@/components/split-container-pane-focus";
import {
  WindowChromeRegion,
  WindowChromeSafeArea,
  useWindowChromeCorners,
  removeWindowChromeCorner,
  resolveChildWindowChromeCorners,
  type WindowChromeCorners,
} from "@/utils/desktop-window";
import { TitlebarDragSurface } from "@/components/desktop/titlebar-drag-surface";
import { type TabDropPreview } from "@/components/split-container-tab-drop-preview";
import { SplitDropZone, type SplitDropZoneHover } from "@/components/split-drop-zone";
import { deriveWorkspacePaneState } from "@/screens/workspace/workspace-pane-state";
import type { WorkspacePaneContentModel } from "@/screens/workspace/workspace-pane-content";
import { WorkspacePanelHost } from "@/screens/workspace/workspace-panel-host";
import type { WorkspaceRef } from "@/workspace/ref";
import {
  WorkspaceDesktopTabsRow,
  useWorkspaceNewTabKeyboardAction,
  type WorkspaceDesktopTabRowItem,
} from "@/screens/workspace/workspace-desktop-tabs-row";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  collectAllPanes,
  createDefaultLayout,
  resolveGroupSizes,
  resolveMainSplitTree,
  selectExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
  type SplitNode,
  type SplitPane,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-store";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { recordRenderProfileReasons, RenderProfile } from "@/utils/render-profiler";
import { isNative } from "@/constants/platform";
import { useCenterChromeLayout } from "@/shell-layout/provider";
import { useWorkspaceScreenModel } from "@/workspace/context";
import { useAppSettings, type AgentTabLayout } from "@/hooks/use-settings";
import {
  mergePaneTabOrder,
  partitionPaneTabsForLayout,
} from "@/screens/workspace/workspace-agent-rail-model";
import { WorkspaceAgentRail } from "@/screens/workspace/workspace-agent-rail";
import {
  clampAgentRailWidth,
  WorkspaceAgentRailResizeHandle,
} from "@/screens/workspace/workspace-agent-rail-resize-handle";

/** Pane width below which the strip wins, and the content the rail must leave beside it. */
const MIN_RAIL_PANE_WIDTH = 420;
const MIN_RAIL_CONTENT_WIDTH = 240;

function resolveUsesAgentRail(input: {
  isCompact: boolean;
  agentTabLayout: AgentTabLayout;
  paneWidth: number;
  railWidth: number;
}): boolean {
  return (
    !input.isCompact &&
    input.agentTabLayout === "vertical" &&
    input.paneWidth >= Math.max(MIN_RAIL_PANE_WIDTH, input.railWidth + MIN_RAIL_CONTENT_WIDTH)
  );
}

function resolvePaneTabLayout(usesAgentRail: boolean): AgentTabLayout {
  return usesAgentRail ? "vertical" : "horizontal";
}

function resolveShowAgentRail(usesAgentRail: boolean, railTabCount: number): boolean {
  return usesAgentRail && railTabCount > 0;
}

function WorkspaceAgentRailColumn({
  enabled,
  width,
  serverId,
  workspaceId,
  tabs,
  activeTabDescriptor,
  onSelectTab,
  onCloseTab,
  onRenameTab,
  onPreviewWidth,
  onCommitWidth,
}: {
  enabled: boolean;
  width: number;
  serverId: string;
  workspaceId: string;
  tabs: readonly WorkspaceTabDescriptor[];
  activeTabDescriptor: WorkspaceTabDescriptor | null;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => Promise<void> | void;
  onRenameTab: (tab: WorkspaceTabDescriptor) => void;
  onPreviewWidth: (width: number) => void;
  onCommitWidth: (width: number) => void;
}) {
  if (!enabled) {
    return null;
  }
  return (
    <>
      <WorkspaceAgentRail
        serverId={serverId}
        workspaceId={workspaceId}
        tabs={tabs}
        activeTabId={activeTabDescriptor?.tabId ?? null}
        width={width}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onRenameTab={onRenameTab}
      />
      <WorkspaceAgentRailResizeHandle
        width={width}
        onPreviewWidth={onPreviewWidth}
        onCommitWidth={onCommitWidth}
      />
    </>
  );
}

interface SplitContainerProps {
  layout: WorkspaceLayout;
  /** The full workspace header: title, project row and workspace actions. */
  renderMainHeader?: () => ReactNode;
  /**
   * The compact workspace header. With one presented pane it carries that pane's tab switcher in
   * place of its tab rail; above a split it carries workspace controls only.
   */
  renderCompactHeader: (paneTabs: WorkspaceCompactHeaderTabs | null) => ReactNode;
  workspace: WorkspaceRef;
  isWorkspaceFocused: boolean;
  uiTabs: WorkspaceTab[];
  hoveredCloseTabKey: string | null;
  setHoveredCloseTabKey: Dispatch<SetStateAction<string | null>>;
  closingTabIds: ReadonlySet<string>;
  onCopyResumeCommand: (agentId: string) => Promise<void> | void;
  onCopyAgentId: (agentId: string) => Promise<void> | void;
  onCopyTerminalId: (terminalId: string) => Promise<void> | void;
  onReloadAgent: (agentId: string) => Promise<void> | void;
  onRenameTab: (tab: WorkspaceTabDescriptor) => void;
  buildPaneContentModel: (input: {
    paneId: string;
    tab: WorkspaceTabDescriptor;
  }) => WorkspacePaneContentModel;
  focusModeEnabled?: boolean;
  compact?: boolean;
  hideCompactHeader?: boolean;
  onExitFocusMode: () => void;
}

interface SplitNodeViewProps extends Omit<SplitContainerProps, "layout"> {
  node: SplitNode;
  uiTabs: WorkspaceTab[];
  focusedPaneId: string | null;
  activeDragTabId: string | null;
  showDropZones: boolean;
  dropPreview: SplitDropZoneHover | null;
  tabDropPreview: TabDropPreview | null;
  windowChromeCorners: WindowChromeCorners;
  maximizedPaneId: string | null;
  workspaceHasMultiplePanes: boolean;
  /**
   * One presented pane draws the workspace header itself and may merge its tabs into the compact
   * header. Split panes share one header above them and always show their tab rails.
   */
  ownsWorkspaceHeader: boolean;
  onTogglePaneMaximized: (paneId: string) => void;
  /** Exact synchronous width available to this split subtree from `ShellLayout`. */
  availableWidth: number;
}

interface SplitPaneViewProps extends Omit<
  SplitNodeViewProps,
  | "node"
  | "focusedPaneId"
  | "activeDragTabId"
  | "showDropZones"
  | "dropPreview"
  | "windowChromeCorners"
> {
  pane: SplitPane;
  uiTabs: WorkspaceTab[];
  isFocused: boolean;
  activeDragTabId: string | null;
  showDropZones: boolean;
  dropPreview: SplitDropZoneHover | null;
  tabDropPreview: TabDropPreview | null;
}

const EMPTY_SPLIT_NODES: SplitNode[] = [];
const EMPTY_SPLIT_SIZES: number[] = [];

export function SplitContainer({
  layout,
  workspace,
  isWorkspaceFocused,
  uiTabs,
  hoveredCloseTabKey,
  setHoveredCloseTabKey,
  closingTabIds,
  onCopyResumeCommand,
  onCopyAgentId,
  onCopyTerminalId,
  onReloadAgent,
  onRenameTab,
  buildPaneContentModel,
  focusModeEnabled,
  compact = false,
  hideCompactHeader = false,
  onExitFocusMode,
  renderMainHeader,
  renderCompactHeader,
}: SplitContainerProps) {
  const workspaceKey = workspace.key;
  const inheritedWindowChromeCorners = useWindowChromeCorners();
  const windowChromeCorners = inheritedWindowChromeCorners;
  const { activeDragTabId, dropPreview, tabDropPreview } = useWorkspaceTabDrag();
  const [maximizedPane, setMaximizedPane] = useState<{
    workspaceKey: string;
    paneId: string;
  } | null>(null);
  const maximizedPaneId =
    maximizedPane?.workspaceKey === workspaceKey ? maximizedPane.paneId : null;
  const effectiveMaximizedPaneId = resolveEffectiveMaximizedPaneId({
    maximizedPaneId,
    focusModeEnabled,
    compact,
  });
  const explorerSidebarPaneId = useWorkspaceLayoutStore((state) =>
    selectExplorerSidebarPaneId(state, workspaceKey),
  );

  const mainRoot = useMemo(
    () => resolveMainSplitTree(layout.root, explorerSidebarPaneId),
    [layout.root, explorerSidebarPaneId],
  );
  const workspaceHasMultiplePanes = Boolean(mainRoot && hasMultipleVisiblePanes(mainRoot));
  useEffect(() => {
    if (
      maximizedPaneId &&
      (focusModeEnabled ||
        !workspaceHasMultiplePanes ||
        !mainRoot ||
        !splitNodeContainsPane(mainRoot, maximizedPaneId))
    ) {
      setMaximizedPane(null);
    }
  }, [focusModeEnabled, mainRoot, maximizedPaneId, workspaceHasMultiplePanes]);
  const handleTogglePaneMaximized = useCallback(
    (paneId: string) => {
      setMaximizedPane((current) =>
        current?.workspaceKey === workspaceKey && current.paneId === paneId
          ? null
          : { workspaceKey, paneId },
      );
    },
    [workspaceKey],
  );
  const splitRoot = useMemo(
    () =>
      resolveSplitContainerRoot({
        root: mainRoot ?? createDefaultLayout().root,
        focusedPaneId: layout.focusedPaneId,
        focusModeEnabled,
        compact,
      }),
    [compact, focusModeEnabled, layout.focusedPaneId, mainRoot],
  );
  const explorerPane = explorerSidebarPaneId
    ? collectAllPanes(layout.root).find((pane) => pane.id === explorerSidebarPaneId)
    : null;
  const mainColumnWindowChromeCorners =
    !compact && !focusModeEnabled && explorerPane && !explorerPane.hidden
      ? removeWindowChromeCorner(inheritedWindowChromeCorners, "top-right")
      : inheritedWindowChromeCorners;
  const mainColumnStyle = styles.mainColumn;
  const renderRoot = useMemo(() => wrapRootPaneForStableMount(splitRoot.root), [splitRoot.root]);
  const centerChrome = useCenterChromeLayout();
  const rootAvailableWidth = focusModeEnabled ? centerChrome.tabRailWidth : centerChrome.width;
  const panesShareWorkspaceHeader = hasMultipleVisiblePanes(splitRoot.root);
  const sharedCompactHeader = useMemo(
    () => (panesShareWorkspaceHeader ? renderCompactHeader(null) : null),
    [panesShareWorkspaceHeader, renderCompactHeader],
  );
  return (
    <RenderProfile id="SplitContainer">
      <View style={styles.workspaceShell}>
        <WindowChromeRegion corners={mainColumnWindowChromeCorners}>
          <View style={mainColumnStyle}>
            {panesShareWorkspaceHeader ? (
              <AdaptiveWorkspaceChrome compactHeader={sharedCompactHeader}>
                {renderMainHeader?.()}
              </AdaptiveWorkspaceChrome>
            ) : null}
            {splitRoot.usesFallbackStrip && <WindowChromeSafeArea placement="below" />}
            {renderRoot ? (
              <SplitNodeView
                node={renderRoot}
                workspace={workspace}
                uiTabs={uiTabs}
                focusedPaneId={layout.focusedPaneId}
                isWorkspaceFocused={isWorkspaceFocused}
                hoveredCloseTabKey={hoveredCloseTabKey}
                setHoveredCloseTabKey={setHoveredCloseTabKey}
                closingTabIds={closingTabIds}
                onCopyResumeCommand={onCopyResumeCommand}
                onCopyAgentId={onCopyAgentId}
                onCopyTerminalId={onCopyTerminalId}
                onReloadAgent={onReloadAgent}
                onRenameTab={onRenameTab}
                buildPaneContentModel={buildPaneContentModel}
                activeDragTabId={activeDragTabId}
                showDropZones={activeDragTabId !== null}
                dropPreview={dropPreview}
                tabDropPreview={tabDropPreview}
                windowChromeCorners={
                  splitRoot.usesFallbackStrip || panesShareWorkspaceHeader
                    ? "none"
                    : windowChromeCorners
                }
                ownsWorkspaceHeader={!panesShareWorkspaceHeader}
                maximizedPaneId={effectiveMaximizedPaneId}
                workspaceHasMultiplePanes={workspaceHasMultiplePanes}
                onTogglePaneMaximized={handleTogglePaneMaximized}
                availableWidth={rootAvailableWidth}
                focusModeEnabled={focusModeEnabled}
                compact={compact}
                hideCompactHeader={hideCompactHeader}
                onExitFocusMode={onExitFocusMode}
                renderMainHeader={renderMainHeader}
                renderCompactHeader={renderCompactHeader}
              />
            ) : null}
          </View>
        </WindowChromeRegion>
      </View>
    </RenderProfile>
  );
}

function SplitGroupChild({
  resizeFlex,
  index,
  hidden,
  children,
}: {
  resizeFlex: SharedValue<number[]>;
  index: number;
  hidden: boolean;
  children: ReactNode;
}) {
  const resizeStyle = useAnimatedStyle(() => ({
    flexGrow: resizeFlex.value[index] ?? 0,
  }));
  const childStyle = useMemo(
    () => [
      styles.groupChild,
      {
        flexShrink: hidden ? 0 : 1,
        flexBasis: 0,
        ...(hidden ? { width: 0, height: 0 } : {}),
      },
    ],
    [hidden],
  );
  return (
    <Animated.View
      style={[childStyle, resizeStyle]}
      testID={hidden ? "split-group-child-hidden" : "split-group-child"}
    >
      {children}
    </Animated.View>
  );
}

/**
 * Flex grow per child, renormalized so the visible ones always sum to 1.
 *
 * `sizes` are fractions, so a two-pane group is `[0.5, 0.5]`. Hiding one child drops the group's
 * total grow factor to 0.5, and CSS hands children that sum to less than 1 only that fraction of
 * the free space — the other half of the row is simply left empty. Renormalizing is what makes a
 * hidden pane give its space back instead of just going invisible. The stored `sizes` are never
 * touched, so unhiding restores the width the user dragged to.
 */
function resolveVisibleGroupFlex(
  children: SplitNode[],
  sizes: number[],
  maximizedPaneId: string | null,
): number[] {
  const visibleTotal = children.reduce(
    (total, child, index) =>
      isSplitNodeHiddenForPresentation(child, maximizedPaneId)
        ? total
        : total + (sizes[index] ?? 1),
    0,
  );
  if (visibleTotal <= 0) {
    return children.map(() => 0);
  }
  return children.map((child, index) =>
    isSplitNodeHiddenForPresentation(child, maximizedPaneId)
      ? 0
      : (sizes[index] ?? 1) / visibleTotal,
  );
}

function isSplitNodeHiddenForPresentation(
  node: SplitNode,
  maximizedPaneId: string | null,
): boolean {
  return (
    isSplitNodeHidden(node) ||
    Boolean(maximizedPaneId && !splitNodeContainsPane(node, maximizedPaneId))
  );
}

function isSplitNodeHidden(node: SplitNode): boolean {
  if (node.kind === "pane") {
    return node.pane.hidden === true;
  }
  return node.group.children.every(isSplitNodeHidden);
}

function SplitNodeView({
  node,
  workspace,
  uiTabs,
  focusedPaneId,
  isWorkspaceFocused,
  hoveredCloseTabKey,
  setHoveredCloseTabKey,
  closingTabIds,
  onCopyResumeCommand,
  onCopyAgentId,
  onCopyTerminalId,
  onReloadAgent,
  onRenameTab,
  buildPaneContentModel,
  activeDragTabId,
  showDropZones,
  dropPreview,
  tabDropPreview,
  windowChromeCorners,
  maximizedPaneId,
  workspaceHasMultiplePanes,
  onTogglePaneMaximized,
  focusModeEnabled,
  compact,
  hideCompactHeader,
  onExitFocusMode,
  ownsWorkspaceHeader,
  renderMainHeader,
  renderCompactHeader,
  availableWidth,
}: SplitNodeViewProps) {
  const { commands } = useWorkspaceScreenModel();
  const [groupContainerSize, setGroupContainerSize] = useState(0);
  const workspaceKey = workspace.key;
  const groupId = node.kind === "group" ? node.group.id : null;
  const groupDirection = node.kind === "group" ? node.group.direction : null;

  const storedGroupSizes = useWorkspaceLayoutStore((state) =>
    groupId ? state.splitSizesByWorkspace[workspaceKey]?.[groupId] : undefined,
  );
  const groupChildren = node.kind === "group" ? node.group.children : EMPTY_SPLIT_NODES;
  // Dragged sizes live per group id, apart from the layout tree, and a group keeps its id when
  // panes are added or removed. A list of the wrong length would leave the dividers past its end
  // unable to move.
  const groupSizes =
    node.kind === "group" ? resolveGroupSizes(node.group, storedGroupSizes) : EMPTY_SPLIT_SIZES;
  const visibleFlex = useMemo(
    () => resolveVisibleGroupFlex(groupChildren, groupSizes, maximizedPaneId),
    [groupChildren, groupSizes, maximizedPaneId],
  );
  const resizeFlex = useSharedValue(visibleFlex);
  useEffect(() => {
    resizeFlex.value = visibleFlex;
  }, [resizeFlex, visibleFlex]);
  const previewResizeSplit = useCallback(
    (_groupId: string, sizes: number[]) => {
      resizeFlex.value = resolveVisibleGroupFlex(groupChildren, sizes, maximizedPaneId);
    },
    [groupChildren, maximizedPaneId, resizeFlex],
  );
  const handleGroupLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const nextSize =
        groupDirection === "horizontal"
          ? event.nativeEvent.layout.width
          : event.nativeEvent.layout.height;
      setGroupContainerSize((current) => (current === nextSize ? current : nextSize));
    },
    [groupDirection],
  );

  const groupStyle = useMemo(
    () => [
      styles.group,
      groupDirection === "horizontal" ? styles.groupHorizontal : styles.groupVertical,
    ],
    [groupDirection],
  );

  if (node.kind === "pane") {
    return (
      <RetainedPanel
        active={node.pane.hidden !== true && (!maximizedPaneId || node.pane.id === maximizedPaneId)}
      >
        <WindowChromeRegion corners={windowChromeCorners}>
          <SplitPaneView
            pane={node.pane}
            uiTabs={uiTabs}
            isFocused={node.pane.id === focusedPaneId}
            workspace={workspace}
            isWorkspaceFocused={isWorkspaceFocused}
            hoveredCloseTabKey={hoveredCloseTabKey}
            setHoveredCloseTabKey={setHoveredCloseTabKey}
            closingTabIds={closingTabIds}
            onCopyResumeCommand={onCopyResumeCommand}
            onCopyAgentId={onCopyAgentId}
            onCopyTerminalId={onCopyTerminalId}
            onReloadAgent={onReloadAgent}
            onRenameTab={onRenameTab}
            buildPaneContentModel={buildPaneContentModel}
            activeDragTabId={activeDragTabId}
            showDropZones={showDropZones}
            dropPreview={dropPreview}
            tabDropPreview={tabDropPreview}
            maximizedPaneId={maximizedPaneId}
            workspaceHasMultiplePanes={workspaceHasMultiplePanes}
            onTogglePaneMaximized={onTogglePaneMaximized}
            focusModeEnabled={focusModeEnabled}
            compact={compact}
            hideCompactHeader={hideCompactHeader}
            onExitFocusMode={onExitFocusMode}
            ownsWorkspaceHeader={ownsWorkspaceHeader}
            renderMainHeader={renderMainHeader}
            renderCompactHeader={renderCompactHeader}
            availableWidth={availableWidth}
          />
        </WindowChromeRegion>
      </RetainedPanel>
    );
  }

  const visibleChildCount = node.group.children.filter(
    (child) => !isSplitNodeHiddenForPresentation(child, maximizedPaneId),
  ).length;
  const horizontalDividerBudget =
    groupDirection === "horizontal" ? Math.max(0, visibleChildCount - 1) : 0;
  const horizontalUsableWidth = Math.max(0, availableWidth - horizontalDividerBudget);

  return (
    <View style={groupStyle} onLayout={handleGroupLayout}>
      {node.group.children.map((child, index) => {
        const childAvailableWidth =
          groupDirection !== "horizontal" || visibleChildCount <= 1
            ? availableWidth
            : Math.round(horizontalUsableWidth * (visibleFlex[index] ?? 0));
        return (
          <Fragment key={getNodeKey(child)}>
            <SplitGroupChild
              resizeFlex={resizeFlex}
              index={index}
              hidden={isSplitNodeHiddenForPresentation(child, maximizedPaneId)}
            >
              <SplitNodeView
                node={child}
                workspace={workspace}
                uiTabs={uiTabs}
                focusedPaneId={focusedPaneId}
                isWorkspaceFocused={isWorkspaceFocused}
                hoveredCloseTabKey={hoveredCloseTabKey}
                setHoveredCloseTabKey={setHoveredCloseTabKey}
                closingTabIds={closingTabIds}
                onCopyResumeCommand={onCopyResumeCommand}
                onCopyAgentId={onCopyAgentId}
                onCopyTerminalId={onCopyTerminalId}
                onReloadAgent={onReloadAgent}
                onRenameTab={onRenameTab}
                buildPaneContentModel={buildPaneContentModel}
                activeDragTabId={activeDragTabId}
                showDropZones={showDropZones}
                dropPreview={dropPreview}
                tabDropPreview={tabDropPreview}
                windowChromeCorners={resolveChildWindowChromeCorners({
                  corners: windowChromeCorners,
                  direction: node.group.direction,
                  isFirst:
                    node.group.children.findIndex(
                      (candidate) => !isSplitNodeHiddenForPresentation(candidate, maximizedPaneId),
                    ) === index,
                  isLast:
                    node.group.children.findLastIndex(
                      (candidate) => !isSplitNodeHiddenForPresentation(candidate, maximizedPaneId),
                    ) === index,
                })}
                maximizedPaneId={maximizedPaneId}
                workspaceHasMultiplePanes={workspaceHasMultiplePanes}
                onTogglePaneMaximized={onTogglePaneMaximized}
                focusModeEnabled={focusModeEnabled}
                compact={compact}
                hideCompactHeader={hideCompactHeader}
                onExitFocusMode={onExitFocusMode}
                ownsWorkspaceHeader={ownsWorkspaceHeader}
                renderMainHeader={renderMainHeader}
                renderCompactHeader={renderCompactHeader}
                availableWidth={childAvailableWidth}
              />
            </SplitGroupChild>
            {index < node.group.children.length - 1 &&
            !isSplitNodeHiddenForPresentation(child, maximizedPaneId) &&
            !isSplitNodeHiddenForPresentation(node.group.children[index + 1], maximizedPaneId) ? (
              <ResizeHandle
                testID="workspace-split-resize-handle"
                direction={node.group.direction}
                groupId={node.group.id}
                index={index}
                sizes={groupSizes}
                containerSize={groupContainerSize}
                onPreviewResizeSplit={previewResizeSplit}
                onResizeSplit={commands.panes.resize}
              />
            ) : null}
          </Fragment>
        );
      })}
    </View>
  );
}

const SplitPaneView = memo(function SplitPaneView({
  pane,
  uiTabs,
  isFocused,
  workspace,
  isWorkspaceFocused,
  hoveredCloseTabKey,
  setHoveredCloseTabKey,
  closingTabIds,
  onCopyResumeCommand,
  onCopyAgentId,
  onCopyTerminalId,
  onReloadAgent,
  onRenameTab,
  buildPaneContentModel,
  activeDragTabId,
  showDropZones,
  dropPreview,
  tabDropPreview,
  maximizedPaneId,
  workspaceHasMultiplePanes,
  onTogglePaneMaximized,
  focusModeEnabled,
  compact,
  hideCompactHeader,
  onExitFocusMode,
  ownsWorkspaceHeader,
  renderMainHeader,
  renderCompactHeader,
  availableWidth,
}: SplitPaneViewProps) {
  recordRenderProfileReasons(`SplitPaneView:${pane.id}`, ["render"]);
  const { commands } = useWorkspaceScreenModel();
  const paneRef = useRef<View | null>(null);
  const stableOnFocusPane = useStableEvent(commands.panes.focus);
  const paneState = useMemo(
    () =>
      deriveWorkspacePaneState({
        pane,
        tabs: uiTabs,
      }),
    [pane, uiTabs],
  );
  const paneTabs = useMemo(() => paneState.tabs.map((tab) => tab.descriptor), [paneState.tabs]);
  const activeTabDescriptor = paneState.activeTab?.descriptor ?? null;
  const { settings, updateSettings } = useAppSettings();
  const [railWidthPreview, setRailWidthPreview] = useState<number | null>(null);
  const railWidth = clampAgentRailWidth(railWidthPreview ?? settings.agentRailWidth);
  const handlePreviewAgentRailWidth = useCallback((next: number) => {
    setRailWidthPreview(next);
  }, []);
  const handleCommitAgentRailWidth = useCallback(
    (next: number) => {
      setRailWidthPreview(null);
      void updateSettings({ agentRailWidth: next });
    },
    [updateSettings],
  );
  // The vertical rail is a wide-layout affordance: a narrow pane keeps the top strip so its
  // content is not squeezed by a fixed-width column.
  const usesAgentRail = resolveUsesAgentRail({
    isCompact: Boolean(compact),
    agentTabLayout: settings.agentTabLayout,
    paneWidth: availableWidth,
    railWidth,
  });
  const tabPartition = useMemo(
    () => partitionPaneTabsForLayout(paneTabs, resolvePaneTabLayout(usesAgentRail)),
    [paneTabs, usesAgentRail],
  );
  const showAgentRail = resolveShowAgentRail(usesAgentRail, tabPartition.railTabs.length);
  const stripTabs = tabPartition.stripTabs;
  const desktopTabRowItems = useMemo<WorkspaceDesktopTabRowItem[]>(
    () =>
      stripTabs.map((tab) => ({
        tab,
        isActive: tab.key === activeTabDescriptor?.key,
        isCloseHovered: hoveredCloseTabKey === tab.key,
        isClosingTab: closingTabIds.has(tab.tabId),
      })),
    [activeTabDescriptor?.key, closingTabIds, hoveredCloseTabKey, stripTabs],
  );

  useEffect(() => {
    if (isNative) {
      return () => {};
    }

    const rawRef: unknown = paneRef.current;
    if (!(rawRef instanceof HTMLElement)) {
      return () => {};
    }
    const paneElement = rawRef;

    const handlePanePointerDown = (event: PointerEvent) => {
      if (!shouldFocusPaneFromEventTarget(event.target)) {
        return;
      }
      stableOnFocusPane(pane.id);
    };

    const handlePaneFocusIn = (event: FocusEvent) => {
      if (!shouldFocusPaneFromEventTarget(event.target)) {
        return;
      }
      stableOnFocusPane(pane.id);
    };

    paneElement.addEventListener("pointerdown", handlePanePointerDown, true);
    paneElement.addEventListener("focusin", handlePaneFocusIn, true);

    return () => {
      paneElement.removeEventListener("pointerdown", handlePanePointerDown, true);
      paneElement.removeEventListener("focusin", handlePaneFocusIn, true);
    };
  }, [stableOnFocusPane, pane.id]);

  const paneId = pane.id;
  const handleCloseTabsToLeft = useCallback(
    (tabId: string) => commands.tabs.closeToLeft(tabId, paneId),
    [commands, paneId],
  );
  const handleCloseTabsToRight = useCallback(
    (tabId: string) => commands.tabs.closeToRight(tabId, paneId),
    [commands, paneId],
  );
  const handleCloseOtherTabs = useCallback(
    (tabId: string) => commands.tabs.closeOthers(tabId, paneId),
    [commands, paneId],
  );
  const handleReorderTabs = useCallback(
    (nextTabs: WorkspaceTabDescriptor[]) => {
      const nextIds = nextTabs.map((tab) => tab.tabId);
      const nextTabIds = usesAgentRail
        ? mergePaneTabOrder(
            paneTabs.map((tab) => tab.tabId),
            nextIds,
          )
        : nextIds;
      commands.tabs.reorder(paneId, nextTabIds);
    },
    [commands, paneId, paneTabs, usesAgentRail],
  );
  const handleSplitRight = useCallback(
    () => commands.panes.splitEmpty({ targetPaneId: paneId, position: "right" }),
    [commands, paneId],
  );
  const handleSplitDown = useCallback(
    () => commands.panes.splitEmpty({ targetPaneId: paneId, position: "bottom" }),
    [commands, paneId],
  );
  const handleTogglePaneMaximized = useCallback(
    () => onTogglePaneMaximized(paneId),
    [onTogglePaneMaximized, paneId],
  );
  const compactHeaderActions = useMemo(
    () => ({
      ...(compact
        ? {}
        : {
            pane: {
              id: paneId,
              splitRight: focusModeEnabled ? undefined : handleSplitRight,
              splitDown: focusModeEnabled ? undefined : handleSplitDown,
              toggleMaximized:
                workspaceHasMultiplePanes && !focusModeEnabled
                  ? handleTogglePaneMaximized
                  : undefined,
              maximized: paneId === maximizedPaneId,
            },
          }),
      closeAbove: handleCloseTabsToLeft,
      closeBelow: handleCloseTabsToRight,
      closeOthers: handleCloseOtherTabs,
    }),
    [
      compact,
      paneId,
      focusModeEnabled,
      handleSplitRight,
      handleSplitDown,
      workspaceHasMultiplePanes,
      handleTogglePaneMaximized,
      maximizedPaneId,
      handleCloseTabsToLeft,
      handleCloseTabsToRight,
      handleCloseOtherTabs,
    ],
  );
  const createNewTab = useCallback(() => {
    commands.tabs.openNewTab({ paneId });
  }, [commands, paneId]);
  useWorkspaceNewTabKeyboardAction({
    ownsKeyboardShortcuts: isFocused && isWorkspaceFocused,
    createNewTab,
  });
  const compactHeader = useMemo(
    () =>
      ownsWorkspaceHeader
        ? renderCompactHeader({
            tabs: paneTabs,
            activeTabKey: activeTabDescriptor?.key ?? "",
            actions: compactHeaderActions,
          })
        : null,
    [
      ownsWorkspaceHeader,
      renderCompactHeader,
      paneTabs,
      activeTabDescriptor?.key,
      compactHeaderActions,
    ],
  );
  return (
    <RenderProfile id={`SplitPaneView:${pane.id}`}>
      <View
        ref={paneRef}
        collapsable={false}
        style={styles.pane}
        testID={`workspace-pane-${pane.id}`}
      >
        {compact && hideCompactHeader ? null : (
          <AdaptiveWorkspaceChrome compactHeader={compactHeader}>
            {ownsWorkspaceHeader ? renderMainHeader?.() : null}
            <WindowChromeRegion corners={focusModeEnabled ? "both" : "none"}>
              <TitlebarDragSurface style={styles.paneTabsDragSurface}>
                <WindowChromeSafeArea placement="inline" style={styles.paneTabs}>
                  <WorkspaceDesktopTabsRow
                    paneId={pane.id}
                    isFocused={isFocused && isWorkspaceFocused}
                    tabs={desktopTabRowItems}
                    workspace={workspace}
                    setHoveredCloseTabKey={setHoveredCloseTabKey}
                    onNavigateTab={commands.tabs.reveal}
                    onCloseTab={commands.tabs.close}
                    onCopyResumeCommand={onCopyResumeCommand}
                    onCopyAgentId={onCopyAgentId}
                    onCopyTerminalId={onCopyTerminalId}
                    onReloadAgent={onReloadAgent}
                    onRenameTab={onRenameTab}
                    onCloseTabsToLeft={handleCloseTabsToLeft}
                    onCloseTabsToRight={handleCloseTabsToRight}
                    onCloseOtherTabs={handleCloseOtherTabs}
                    onCreateNewTab={commands.tabs.openNewTab}
                    onReorderTabs={handleReorderTabs}
                    ownsKeyboardShortcuts={false}
                    externalDndContext
                    activeDragTabId={activeDragTabId}
                    tabDropPreviewIndex={
                      tabDropPreview?.paneId === pane.id ? tabDropPreview.indicatorIndex : null
                    }
                    showPaneSplitActions={!focusModeEnabled}
                    showPaneMaximizeAction={workspaceHasMultiplePanes && !focusModeEnabled}
                    paneMaximized={paneId === maximizedPaneId}
                    onTogglePaneMaximized={handleTogglePaneMaximized}
                    onSplitRight={handleSplitRight}
                    onSplitDown={handleSplitDown}
                    focusModeEnabled={Boolean(focusModeEnabled)}
                    onExitFocusMode={onExitFocusMode}
                    availableWidth={availableWidth}
                  />
                </WindowChromeSafeArea>
              </TitlebarDragSurface>
            </WindowChromeRegion>
          </AdaptiveWorkspaceChrome>
        )}

        <View style={styles.paneBody}>
          <WorkspaceAgentRailColumn
            enabled={showAgentRail}
            width={railWidth}
            serverId={workspace.serverId}
            workspaceId={workspace.workspaceId}
            tabs={tabPartition.railTabs}
            activeTabDescriptor={activeTabDescriptor}
            onSelectTab={commands.tabs.reveal}
            onCloseTab={commands.tabs.close}
            onRenameTab={onRenameTab}
            onPreviewWidth={handlePreviewAgentRailWidth}
            onCommitWidth={handleCommitAgentRailWidth}
          />
          <View style={styles.paneContent}>
            <WorkspacePanelHost
              paneId={pane.id}
              tabs={paneTabs}
              activeTabId={activeTabDescriptor?.tabId ?? null}
              workspace={workspace}
              isWorkspaceFocused={isWorkspaceFocused}
              isPaneFocused={isFocused}
              onFocusPane={stableOnFocusPane}
              buildPaneContentModel={buildPaneContentModel}
            />
            <SplitDropZone paneId={pane.id} active={showDropZones} preview={dropPreview} />
          </View>
        </View>
      </View>
    </RenderProfile>
  );
});

function getNodeKey(node: SplitNode): string {
  if (node.kind === "pane") {
    return node.pane.id;
  }
  return node.group.id;
}

function wrapRootPaneForStableMount(node: SplitNode): SplitNode {
  if (node.kind === "group") {
    return node;
  }

  return {
    kind: "group",
    group: {
      id: `root:${node.pane.id}`,
      direction: "horizontal",
      children: [node],
      sizes: [1],
    },
  };
}

const styles = StyleSheet.create((theme) => ({
  workspaceShell: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    flexDirection: "row",
  },
  mainColumn: {
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
    minHeight: 0,
  },
  group: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  groupHorizontal: {
    flexDirection: "row",
  },
  groupVertical: {
    flexDirection: "column",
  },
  groupChild: {
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
  },
  pane: {
    position: "relative",
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    backgroundColor: theme.colors.surface0,
    overflow: "hidden",
  },
  paneTabsDragSurface: {
    position: "relative",
    minWidth: 0,
  },
  paneTabs: {
    position: "relative",
    minWidth: 0,
  },
  paneBody: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    flexDirection: "row",
  },
  paneContent: {
    position: "relative",
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
}));
