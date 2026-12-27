// One stdio bridge per ACP session. Kimi Desktop owns its process and history.
import { randomUUID } from "node:crypto";
import { aborted } from "node:util";
import { resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import {
  AgentSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
  type Agent,
  type ContentBlock,
  type SessionConfigOption,
  type SessionUpdate,
} from "@agentclientprotocol/sdk";
import { discoverKimiDesktop, kimiDesktopUnavailable, type KimiDesktop } from "./kimi-desktop.js";

interface Model {
  provider: string;
  model: string;
  display_name?: string;
  support_efforts?: string[];
  default_effort?: string;
}
interface Profile {
  model?: string;
  thinking?: string;
}
interface Workspace {
  id: string;
  root: string;
  kind: string;
}
interface Session {
  id: string;
  workspace_root: string;
  environment_cwd?: string;
  activity: string;
  last_turn_outcome?: string;
}
type Interaction = { interaction_id: string; tool_call_id?: string } & (
  | {
      kind: "approval";
      request: { tool_name: string; action: string; tool_input_display?: unknown };
    }
  | {
      kind: "question";
      request: {
        questions: {
          id: string;
          question: string;
          options: { id: string; label: string }[];
          multi_select?: boolean;
        }[];
      };
    }
);
type Item = { item_id: string } & (
  | { type: "user_message"; text: string; prompt_ids: string[] }
  | { type: "assistant_message" | "reasoning"; text: string }
  | {
      type: "tool_call";
      name: string;
      status: string;
      outcome?: string;
      input?: unknown;
      output?: string;
    }
);
interface Turn {
  ordinal: number;
  items: Item[];
  error?: { message: string };
}
interface Page {
  turns: Turn[];
  has_more: boolean;
}
interface WaitResult {
  session: Session;
  pending_interactions: Interaction[];
  timed_out: boolean;
}

function modelId(model: Model) {
  // Desktop returns configured aliases such as kimi-code/k3 for managed providers.
  return model.model.includes("/") ? model.model : model.provider + "/" + model.model;
}

function samePath(a: string, b: string) {
  return resolve(a).toLowerCase() === resolve(b).toLowerCase();
}

function createAgent(connection: AgentSideConnection, probe: boolean): Agent {
  let desktop: KimiDesktop;
  let models: Model[] = [];
  let profile: Profile = {};
  let sessionId: string;
  let active: AbortController | undefined;

  function options(): SessionConfigOption[] {
    const model = models.find((m) => modelId(m) === profile.model) ?? models[0];
    if (!model) return [];
    const result: SessionConfigOption[] = [
      {
        type: "select",
        category: "model",
        id: "model",
        name: "Model",
        currentValue: modelId(model),
        options: models.map((m) => ({ value: modelId(m), name: m.display_name ?? m.model })),
      },
    ];
    const efforts = model.support_efforts;
    if (efforts?.length)
      result.push({
        type: "select",
        category: "thought_level",
        id: "thinking",
        name: "Thinking",
        currentValue: profile.thinking ?? model.default_effort ?? efforts[0],
        options: efforts.map((value) => ({ value, name: value })),
      });
    return result;
  }

  function route() {
    if (probe || !sessionId) throw new Error("No active Kimi Code Desktop session");
    return "sessions/" + encodeURIComponent(sessionId);
  }

  async function setProfile(agent_config: Profile) {
    const { agent } = await desktop.request<{ agent: Profile }>(route() + "/profile", {
      agent_config,
    });
    profile = agent;
  }

  function send(update: SessionUpdate) {
    return connection.sessionUpdate({ sessionId, update });
  }

  async function emitTurns(turns: Turn[], seen: Map<string, string>, replay: boolean) {
    for (const turn of turns) {
      for (const item of turn.items) {
        const previous = seen.get(item.item_id);
        if (item.type === "tool_call") {
          const ended = item.outcome === "completed" ? "completed" : "failed";
          const status = item.status === "running" ? "in_progress" : ended;
          if (previous === status) continue;
          seen.set(item.item_id, status);
          await send({
            sessionUpdate: previous ? "tool_call_update" : "tool_call",
            toolCallId: item.item_id,
            title: item.name,
            status,
            rawInput: item.input,
            rawOutput: item.output,
            content: item.output
              ? [{ type: "content", content: { type: "text", text: item.output } }]
              : [],
          });
        } else if (
          item.type === "assistant_message" ||
          item.type === "reasoning" ||
          (replay && item.type === "user_message")
        ) {
          if (!item.text || previous === item.text) continue;
          seen.set(item.item_id, item.text);
          const text =
            previous && item.text.startsWith(previous)
              ? item.text.slice(previous.length)
              : item.text;
          await send({
            sessionUpdate: (
              {
                user_message: "user_message_chunk",
                reasoning: "agent_thought_chunk",
                assistant_message: "agent_message_chunk",
              } as const
            )[item.type],
            content: { type: "text", text },
          });
        }
      }
    }
  }

  async function readTurns(promptId?: string, userMessageId?: string) {
    let before = "";
    const turns: Turn[] = [];
    for (;;) {
      const page = await desktop.request<Page>(
        route() + "/agents/main/turns?page_size=50" + before,
      );
      turns.unshift(...page.turns);
      if (promptId) {
        const index = turns.findIndex((t) =>
          t.items.some(
            (i) =>
              i.type === "user_message" &&
              (i.item_id === userMessageId || i.prompt_ids?.includes(promptId)),
          ),
        );
        if (index >= 0) return turns.slice(index);
        // A queued prompt may not have appeared in the turn log yet.
        return [];
      }
      if (!page.has_more || !page.turns.length) return turns;
      before = "&before_ordinal=" + page.turns[0].ordinal;
    }
  }

  async function respond(interaction: Interaction, signal: AbortSignal) {
    if (signal.aborted) return;
    const path = route() + "/interactions/" + encodeURIComponent(interaction.interaction_id);
    const toolCallId = interaction.tool_call_id ?? interaction.interaction_id;
    if (interaction.kind === "approval") {
      const { action, tool_name, tool_input_display } = interaction.request;
      const { outcome } = await connection.requestPermission({
        sessionId,
        toolCall: { toolCallId, title: action || tool_name, rawInput: tool_input_display },
        options: [
          { kind: "allow_once", name: "Allow once", optionId: "approved" },
          { kind: "reject_once", name: "Reject", optionId: "rejected" },
        ],
      });
      if (signal.aborted) return;
      const decision =
        outcome.outcome === "selected" && outcome.optionId === "approved" ? "approved" : "rejected";
      await desktop.request(path, { kind: "approval", decision });
    } else {
      const answers: Record<string, unknown> = {};
      for (const question of interaction.request.questions) {
        const { outcome } = await connection.requestPermission({
          sessionId,
          toolCall: { toolCallId, title: question.question },
          options: question.options.map((o) => ({
            kind: "allow_once",
            name: o.label,
            optionId: o.id,
          })),
        });
        if (signal.aborted) return;
        if (outcome.outcome === "cancelled") answers[question.id] = { kind: "skipped" };
        else
          answers[question.id] = question.multi_select
            ? { kind: "multi", option_ids: [outcome.optionId] }
            : { kind: "single", option_id: outcome.optionId };
      }
      await desktop.request(path, { kind: "question", answers });
    }
  }

  return {
    async initialize() {
      const instance = await discoverKimiDesktop();
      if (!instance) throw new Error(kimiDesktopUnavailable);
      desktop = instance;
      models = (await desktop.request<{ items: Model[] }>("models")).items;
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: false, sse: false } },
      };
    },
    async authenticate() {},
    async newSession({ cwd }) {
      if (probe) return { sessionId: "catalog", configOptions: options() };
      const workspaces = await desktop.request<{ items: Workspace[] }>("workspaces");
      const matches = workspaces.items.filter((w) => samePath(w.root, cwd));
      const workspace = matches.find((w) => w.kind === "managed") ?? matches[0];
      const session = await desktop.request<Session>("sessions", {
        ...(workspace ? { workspace_id: workspace.id } : { workspace_root: cwd }),
        agent_config: { permission_mode: "manual" },
      });
      sessionId = session.id;
      await setProfile({});
      return { sessionId, configOptions: options() };
    },
    async loadSession(params) {
      sessionId = params.sessionId;
      const session = await desktop.request<Session>(route());
      if (!samePath(session.environment_cwd || session.workspace_root, params.cwd)) {
        throw new Error("Kimi Code Desktop session belongs to another directory");
      }
      await setProfile({});
      await emitTurns(await readTurns(), new Map(), true);
      return { configOptions: options() };
    },
    async setSessionConfigOption({ configId, value }) {
      if (typeof value !== "string" || (configId !== "model" && configId !== "thinking"))
        throw new Error("Invalid Kimi option");
      const change = { [configId]: value };
      if (probe) profile = change;
      else await setProfile(change);
      return { configOptions: options() };
    },
    async prompt({ prompt }) {
      if (active) throw new Error("Kimi Code Desktop turn already in progress");
      const content = prompt.map((block: ContentBlock) => {
        if (block.type !== "text")
          throw new Error("Kimi Code Desktop currently requires a text prompt");
        return { type: "text", text: block.text };
      });
      const prompt_id = randomUUID();
      active = new AbortController();
      const { signal } = active;
      const cancelled = aborted(signal, active);
      const seen = new Map<string, string>();
      try {
        const submitted = await desktop.request<{ status: string; user_message_id?: string }>(
          route() + "/prompts",
          {
            prompt_id,
            content,
          },
        );
        if (!["running", "queued"].includes(submitted.status))
          throw new Error("Kimi prompt " + submitted.status);
        while (!signal.aborted) {
          const state = await desktop.request<WaitResult>(route() + ":wait", { timeout_ms: 1000 });
          if (signal.aborted) break;
          const turns = await readTurns(prompt_id, submitted.user_message_id);
          await emitTurns(turns, seen, false);
          if (state.pending_interactions.length) {
            if (!turns.length)
              throw new Error("Another Kimi turn needs attention in Kimi Code Desktop");
            for (const interaction of state.pending_interactions) {
              await Promise.race([respond(interaction, signal), cancelled]);
            }
          } else if (!state.timed_out && state.session.activity !== "turn") {
            if (state.session.last_turn_outcome === "interrupted")
              return { stopReason: "cancelled" };
            if (state.session.last_turn_outcome === "failed")
              throw new Error(turns.at(-1)?.error?.message || "Kimi Code Desktop turn failed");
            if (!turns.length)
              throw new Error("Kimi Code Desktop did not return the submitted prompt");
            return { stopReason: "end_turn" };
          }
        }
        return { stopReason: "cancelled" };
      } finally {
        active = undefined;
      }
    },
    async cancel() {
      if (!active) return;
      active.abort();
      await desktop.request(route() + ":cancel", { include_background: false });
    },
  };
}

const stream = ndJsonStream(
  Writable.toWeb(process.stdout),
  Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
);
const bridge = new AgentSideConnection(
  (connection) => createAgent(connection, process.argv.includes("--probe")),
  stream,
);

await bridge.closed;
