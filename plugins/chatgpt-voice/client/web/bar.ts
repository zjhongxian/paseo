import type { PluginHostProps } from "@getpaseo/plugin/client";

const HEIGHT = 32;
const STEP = 5;
const ICONS = {
  cancel: '<path d="M18 6 6 18M6 6l12 12" stroke-width="2.5"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor"/>',
  send: '<path d="m5 12 7-7 7 7M12 19V5"/>',
};

export interface BarOptions {
  toolbar: HTMLElement;
  /** A question has a dedicated row that scrolls and clips with its form. */
  inline?: boolean;
  theme: PluginHostProps["theme"];
  labels: { cancel: string; stop: string; send: string };
  onCancel(): void;
  onStop(): void;
  onSend(): void;
  /** The composer left the screen, for example because the user changed tabs. */
  onHidden(): void;
}

export interface Bar {
  element: HTMLElement;
  addLevel(level: number): void;
  setBusy(): void;
  remove(): void;
}

function createButton(icon: string, label: string, onPress: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon}</svg>`;
  Object.assign(button.style, {
    width: `${HEIGHT}px`,
    height: `${HEIGHT}px`,
    flex: "none",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "0",
    borderRadius: "50%",
    cursor: "pointer",
  });
  // Keep the cursor in the prompt.
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", onPress);
  return button;
}

/**
 * The recording controls, drawn over the composer's toolbar row so the prompt above stays visible.
 * It is a popover because Paseo then leaves Escape to the plugin instead of stopping the agent.
 */
export function showBar(options: BarOptions): Bar {
  const { colors } = options.theme;
  const element = document.createElement("div");
  element.dataset.testid = "chatgpt-voice-bar";
  Object.assign(element.style, {
    position: options.inline ? "relative" : "fixed",
    inset: "auto",
    margin: "0",
    padding: "0",
    border: "0",
    boxSizing: "border-box",
    overflow: "hidden",
    display: "flex",
    alignItems: "center",
    gap: "12px",
    height: `${HEIGHT}px`,
    background: colors.surface1,
    color: colors.foreground,
  });

  const cancel = createButton(ICONS.cancel, options.labels.cancel, options.onCancel);
  const stop = createButton(ICONS.stop, options.labels.stop, options.onStop);
  const send = createButton(ICONS.send, options.labels.send, options.onSend);
  for (const button of [cancel, stop])
    Object.assign(button.style, {
      background: "transparent",
      color: colors.foreground,
      border: `1px solid ${colors.border}`,
    });
  Object.assign(send.style, {
    background: colors.accent,
    color: colors.accentForeground,
    border: "0",
  });
  const canvas = document.createElement("canvas");
  Object.assign(canvas.style, { flex: "1", minWidth: "0", height: `${HEIGHT}px` });
  const actions = document.createElement("div");
  Object.assign(actions.style, { display: "flex", gap: "8px" });
  actions.append(stop, send);
  element.append(cancel, canvas, actions);
  if (options.inline) {
    options.toolbar.append(element);
  } else {
    element.popover = "manual";
    document.body.append(element);
    element.showPopover();
  }

  const levels: number[] = [];
  let changed = true;
  let frame = 0;

  const draw = () => {
    const width = canvas.clientWidth;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(HEIGHT * scale);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.scale(scale, scale);
    context.fillStyle = colors.foregroundMuted;
    const count = Math.floor(width / STEP);
    for (let index = 0; index < count; index += 1) {
      const level = levels[levels.length - count + index] ?? 0;
      const quiet = level < 0.04;
      const height = quiet ? 2 : 4 + level * (HEIGHT - 8);
      context.globalAlpha = quiet ? 0.5 : 1;
      context.fillRect(index * STEP, (HEIGHT - height) / 2, 2, height);
    }
  };

  const follow = () => {
    const rect = options.toolbar.getBoundingClientRect();
    if (rect.width === 0) {
      options.onHidden();
      return;
    }
    const left = options.inline ? "auto" : `${rect.left}px`;
    const top = options.inline ? "auto" : `${rect.top + (rect.height - HEIGHT) / 2}px`;
    const width = `${rect.width}px`;
    const { style } = element;
    if (style.left !== left || style.top !== top || style.width !== width) {
      Object.assign(style, { left, top, width });
      changed = true;
    }
    if (changed) draw();
    changed = false;
    frame = requestAnimationFrame(follow);
  };
  follow();

  return {
    element,
    addLevel(level) {
      levels.push(level);
      if (levels.length > 1000) levels.splice(0, 500);
      changed = true;
    },
    setBusy() {
      for (const button of [stop, send]) {
        button.disabled = true;
        button.style.opacity = "0.5";
      }
    },
    remove() {
      cancelAnimationFrame(frame);
      element.remove();
    },
  };
}
