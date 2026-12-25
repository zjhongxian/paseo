/**
 * Finds the parts of Paseo's composer that the plugin API does not expose: the built-in microphone,
 * the send button and the toolbar row. Everything is looked up by icon, so it works in every
 * language. When Paseo changes its layout these return null and Paseo's own dictation runs.
 */
const MIC_ICON = 'path[d^="M19 10v2a7"]';
const SEND_ICONS = 'path[d="m5 12 7-7 7 7"], path[d="m9 10-5 5 5 5"]';
const BUTTON = 'button, [role="button"]';

export interface ComposerDom {
  root: HTMLElement;
  toolbar: HTMLElement;
  microphone: HTMLElement;
}

export function findComposer(marker: HTMLElement): ComposerDom | null {
  const root = marker.closest<HTMLElement>('[data-testid="message-input-root"]');
  const microphone = root?.querySelector(MIC_ICON)?.closest<HTMLElement>(BUTTON);
  if (!root || !microphone) return null;
  let toolbar = microphone.parentElement;
  while (toolbar && !toolbar.contains(marker)) toolbar = toolbar.parentElement;
  return toolbar && root.contains(toolbar) ? { root, toolbar, microphone } : null;
}

/** Offers each click to `handle` before React sees it. A click it takes goes no further. */
export function interceptClicks(handle: (target: Node) => boolean): () => void {
  const onClick = (event: MouseEvent) => {
    if (!(event.target instanceof Node) || !handle(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

export function isDisabled(button: HTMLElement): boolean {
  return button.getAttribute("aria-disabled") === "true" || button.hasAttribute("disabled");
}

export function cursorIn(root: HTMLElement, prompt: string): number {
  const input = root.querySelector("textarea");
  return input && input.value === prompt ? input.selectionStart : prompt.length;
}

export function promptIn(root: HTMLElement): string | undefined {
  return root.querySelector("textarea")?.value;
}

/** Presses Paseo's send button, so the user's own queue or interrupt setting applies. */
export async function pressSend(root: HTMLElement, prompt: string): Promise<boolean> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The same place shows a stop button while the prompt is empty, so match the icon too.
    const buttons = [...root.querySelectorAll<HTMLElement>(BUTTON)];
    const send = buttons.findLast(
      (button) => button.querySelector(SEND_ICONS) || button.dataset.testid?.endsWith("-submit"),
    );
    if (promptIn(root) === prompt && send && !isDisabled(send)) {
      send.click();
      return true;
    }
  }
  return false;
}
