import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { FlatList, Text, View, type ListRenderItemInfo } from "react-native";
import { useTranslation } from "react-i18next";
import Check from "lucide-react-native/icons/check";
import Clock from "lucide-react-native/icons/clock";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import invariant from "tiny-invariant";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { DropdownTrigger } from "@/components/ui/dropdown-trigger";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  PaneContentToolbar,
  paneContentToolbarIconSize,
  paneContentToolbarTrailingPadding,
  ToolbarButton,
  ToolbarControls,
} from "@/components/ui/pane-content-toolbar";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SearchField } from "@/components/ui/search-field";
import {
  useProviderIcons,
  type ProviderIconComponent,
  type ProviderIconProps,
} from "@/components/provider-icons";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useCompactTimeAgo } from "@/hooks/use-time-ago";
import { useAgentHistory, type AgentHistorySortKey } from "@/hooks/use-agent-history";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { usePaneContext } from "@/panels/pane-context";
import { definePanel, type PanelPresentation } from "@/panels/panel-registry";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { openWorkspaceTargetAtLocation } from "@/workspace-tabs/open-beside";
import { navigateToAgent } from "@/utils/navigate-to-agent";

const SEARCH_DEBOUNCE_MS = 200;

const ThemedHistory = withUnistyles(Clock);
const ThemedCheck = withUnistyles(Check);
const ThemedRotateCw = withUnistyles(RotateCw);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const extraMutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });

const agentHistoryPanelPresentation = {
  label: (t) => t("panels.agentHistory.label"),
  subtitle: (t) => t("panels.agentHistory.subtitle"),
  tooltip: (t) => t("panels.agentHistory.tooltip"),
  icon: ThemedHistory,
} satisfies PanelPresentation;

function ProviderIconGlyph({
  Icon,
  size,
  color,
}: ProviderIconProps & { Icon: ProviderIconComponent }) {
  return <Icon size={size} color={color} />;
}

const ThemedProviderIconGlyph = withUnistyles(ProviderIconGlyph);

function HistoryTime({ date }: { date: Date }) {
  const label = useCompactTimeAgo(date);
  return <Text style={styles.time}>{label}</Text>;
}

interface AgentHistoryRowProps {
  agent: AggregatedAgent;
  sort: AgentHistorySortKey;
  fallbackTitle: string;
  archivedLabel: string;
  getProviderIcon: (provider: string) => ProviderIconComponent;
  onOpen: (agent: AggregatedAgent) => void;
}

const AgentHistoryRow = memo(function AgentHistoryRow({
  agent,
  sort,
  fallbackTitle,
  archivedLabel,
  getProviderIcon,
  onOpen,
}: AgentHistoryRowProps) {
  const handlePress = useCallback(() => onOpen(agent), [agent, onOpen]);
  const timestamp = sort === "created_at" ? agent.createdAt : agent.lastActivityAt;
  const title = agent.title || fallbackTitle;

  return (
    <PressHighlight
      accessibilityRole="button"
      onPress={handlePress}
      style={styles.row}
      highlightStyle={styles.rowHighlight}
      testID={`agent-history-row-${agent.id}`}
    >
      <ThemedProviderIconGlyph
        Icon={getProviderIcon(agent.provider)}
        size={ICON_SIZE.sm}
        uniProps={mutedColorMapping}
      />
      <Text numberOfLines={1} style={styles.title}>
        {title}
      </Text>
      {agent.archivedAt ? <Text style={styles.archived}>{archivedLabel}</Text> : null}
      <HistoryTime date={timestamp} />
    </PressHighlight>
  );
});

function HistoryListFooter() {
  return (
    <View style={styles.footer}>
      <ThemedLoadingSpinner size="small" uniProps={mutedColorMapping} />
    </View>
  );
}

function AgentHistoryPanel() {
  const { t } = useTranslation();
  const { serverId, workspaceId, target } = usePaneContext();
  invariant(target.kind === "agent_history", "AgentHistoryPanel requires agent_history target");
  const active = useRetainedPanelActive();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<AgentHistorySortKey>("updated_at");
  const search = useDebouncedValue(query.trim(), SEARCH_DEBOUNCE_MS);
  const history = useAgentHistory({
    serverId,
    workspaceId,
    excludeSubagents: true,
    sort,
    search,
    enabled: active,
  });
  const getProviderIcon = useProviderIcons(serverId);
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  const openAgent = useCallback(
    (agent: AggregatedAgent) => {
      if (agent.archivedAt) {
        navigateToAgent({
          serverId,
          agentId: agent.id,
          workspaceId,
          pin: true,
        });
        return;
      }
      openWorkspaceTargetAtLocation({
        workspaceKey,
        target: { kind: "agent", agentId: agent.id },
        location: "main",
      });
    },
    [serverId, workspaceId, workspaceKey],
  );
  const selectUpdated = useCallback(() => setSort("updated_at"), []);
  const selectCreated = useCallback(() => setSort("created_at"), []);
  const refreshAll = history.refreshAll;
  const refresh = useCallback(() => void refreshAll(), [refreshAll]);
  const sortLabel =
    sort === "created_at"
      ? t("panels.agentHistory.createdAt")
      : t("panels.agentHistory.lastUpdated");
  const updatedCheck = useMemo(
    () =>
      sort === "updated_at" ? (
        <ThemedCheck size={ICON_SIZE.xs} uniProps={mutedColorMapping} />
      ) : undefined,
    [sort],
  );
  const createdCheck = useMemo(
    () =>
      sort === "created_at" ? (
        <ThemedCheck size={ICON_SIZE.xs} uniProps={mutedColorMapping} />
      ) : undefined,
    [sort],
  );
  const toolbarControlsStyle = useMemo(
    () => ({ paddingRight: paneContentToolbarTrailingPadding(false, "glyph") }),
    [],
  );
  const fallbackTitle = t("agentList.fallbackTitle");
  const archivedLabel = t("agentList.badges.archived");
  const renderRow = useCallback(
    ({ item }: ListRenderItemInfo<AggregatedAgent>) => (
      <AgentHistoryRow
        agent={item}
        sort={sort}
        fallbackTitle={fallbackTitle}
        archivedLabel={archivedLabel}
        getProviderIcon={getProviderIcon}
        onOpen={openAgent}
      />
    ),
    [archivedLabel, fallbackTitle, getProviderIcon, openAgent, sort],
  );
  const keyExtractor = useCallback((agent: AggregatedAgent) => `${agent.serverId}:${agent.id}`, []);
  const isSearching = search !== query.trim();
  const showInitialLoading = history.agents.length === 0 && (history.isLoading || isSearching);
  const showLoadError =
    history.agents.length === 0 && (history.isError || history.hostErrors.length > 0);
  const emptyLabel = query.trim()
    ? t("panels.agentHistory.emptySearch")
    : t("panels.agentHistory.empty");
  let content: ReactNode;
  if (showInitialLoading) {
    content = (
      <View style={styles.centerState}>
        <ThemedLoadingSpinner size="large" uniProps={mutedColorMapping} />
      </View>
    );
  } else if (showLoadError) {
    content = (
      <View style={styles.centerState}>
        <Text style={styles.errorText}>{t("panels.agentHistory.loadFailed")}</Text>
        <Button
          variant="outline"
          size="sm"
          loading={history.isRevalidating}
          onPress={refresh}
          testID="agent-history-retry"
        >
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  } else if (history.agents.length === 0) {
    content = (
      <View style={styles.centerState}>
        <Text style={styles.emptyText}>{emptyLabel}</Text>
      </View>
    );
  } else {
    content = (
      <FlatList
        style={styles.list}
        data={history.agents}
        renderItem={renderRow}
        keyExtractor={keyExtractor}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        onEndReached={history.hasMore ? history.loadMore : undefined}
        onEndReachedThreshold={0.5}
        ListFooterComponent={history.isLoadingMore ? HistoryListFooter : null}
        initialNumToRender={30}
        maxToRenderPerBatch={40}
        windowSize={12}
        testID="agent-history-list"
      />
    );
  }

  return (
    <View style={styles.container} testID="agent-history-panel">
      <PaneContentToolbar style={styles.toolbar} testID="agent-history-toolbar">
        <DropdownMenu>
          <DropdownTrigger
            accessibilityLabel={t("panels.agentHistory.sortBy")}
            size="sm"
            testID="agent-history-sort-trigger"
          >
            {sortLabel}
          </DropdownTrigger>
          <DropdownMenuContent
            side="bottom"
            align="start"
            offset={4}
            minWidth={180}
            testID="agent-history-sort-menu"
          >
            <DropdownMenuItem
              trailing={updatedCheck}
              onSelect={selectUpdated}
              testID="agent-history-sort-updated"
            >
              {t("panels.agentHistory.lastUpdated")}
            </DropdownMenuItem>
            <DropdownMenuItem
              trailing={createdCheck}
              onSelect={selectCreated}
              testID="agent-history-sort-created"
            >
              {t("panels.agentHistory.createdAt")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <ToolbarControls style={toolbarControlsStyle}>
          <ToolbarButton
            label={
              history.isRevalidating
                ? t("panels.agentHistory.refreshing")
                : t("panels.agentHistory.refresh")
            }
            disabled={history.isRevalidating}
            onPress={refresh}
            testID="agent-history-refresh"
          >
            <View style={styles.refreshIcon}>
              {history.isRevalidating ? (
                <ThemedLoadingSpinner
                  size={paneContentToolbarIconSize(false)}
                  uniProps={extraMutedColorMapping}
                />
              ) : (
                <ThemedRotateCw
                  size={paneContentToolbarIconSize(false)}
                  uniProps={extraMutedColorMapping}
                />
              )}
            </View>
          </ToolbarButton>
        </ToolbarControls>
      </PaneContentToolbar>
      {history.isSearchSupported ? (
        <View style={styles.searchRow}>
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder={t("panels.agentHistory.searchPlaceholder")}
            clearAccessibilityLabel={t("panels.agentHistory.clearSearch")}
            fullWidth
            size="sm"
            testID="agent-history-search-input"
            clearTestID="agent-history-search-clear"
          />
        </View>
      ) : null}
      {history.hostErrors.length > 0 && history.agents.length > 0 ? (
        <Text style={styles.errorBanner}>{t("panels.agentHistory.loadFailed")}</Text>
      ) : null}
      {history.isSearchTruncated ? (
        <Text style={styles.searchHint}>{t("panels.agentHistory.searchTruncated")}</Text>
      ) : null}
      {content}
    </View>
  );
}

export const agentHistoryPanelRegistration = definePanel("agent_history", {
  component: AgentHistoryPanel,
  presentation: agentHistoryPanelPresentation,
});

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surfaceSidebar,
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: theme.spacing[3],
    backgroundColor: theme.colors.surfaceSidebar,
  },
  searchRow: {
    paddingHorizontal: theme.spacing[1.5],
    paddingTop: theme.spacing[2],
  },
  list: {
    flex: 1,
    minHeight: 0,
  },
  listContent: {
    padding: theme.spacing[1.5],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  rowHighlight: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  title: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  time: {
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  archived: {
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  errorText: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  errorBanner: {
    marginHorizontal: theme.spacing[3],
    marginTop: theme.spacing[2],
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
  },
  searchHint: {
    marginHorizontal: theme.spacing[3],
    marginTop: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  refreshIcon: {
    width: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  footer: {
    alignItems: "center",
    padding: theme.spacing[3],
  },
}));
