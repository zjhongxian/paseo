import React from "react";
import { cleanup, render } from "@testing-library/react";
import { Dimensions } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import type { ImageAttachment, MessagePayload, TextReplacement } from "@/composer/types";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { ToastProvider } from "@/contexts/toast-context";
import {
  PointerCapabilitiesProvider,
  type PointerCapabilitiesSource,
} from "@/hooks/pointer-capabilities";
import type { SendShortcut } from "@/hooks/use-settings";
import { HardwareKeyboardPresenceProvider, type HardwareKeyboardPresenceSource } from "@/keyboard";
import { createHardwareKeyboardPresence } from "@/keyboard/internal/hardware-presence";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { MessageInput } from "./input";

vi.stubGlobal("React", React);

const FINE_POINTER_SNAPSHOT = { finePointer: true, touchScreen: false };
const COARSE_POINTER_SNAPSHOT = { finePointer: false, touchScreen: true };

const FINE_POINTER_SOURCE: PointerCapabilitiesSource = {
  getSnapshot: () => FINE_POINTER_SNAPSHOT,
  subscribe: () => () => {},
  hasTouchPrimaryPointer: () => false,
};

const COARSE_POINTER_SOURCE: PointerCapabilitiesSource = {
  getSnapshot: () => COARSE_POINTER_SNAPSHOT,
  subscribe: () => () => {},
  hasTouchPrimaryPointer: () => true,
};

const NO_HARDWARE_KEYBOARD: HardwareKeyboardPresenceSource = createHardwareKeyboardPresence({
  read: () => false,
  watch: () => () => {},
});

const EMPTY_REPLACEMENT: TextReplacement = {
  kind: "initial",
  key: "initial:0",
  text: "",
};

const EMPTY_ATTACHMENTS: [] = [];
const EMPTY_MENU_ITEMS: [] = [];

function renderComposer(options: {
  client?: DaemonClient;
  onAddImages?: (images: ImageAttachment[]) => void;
  sendShortcut?: SendShortcut;
  pointer?: PointerCapabilitiesSource;
  hardwareKeyboard?: HardwareKeyboardPresenceSource;
  onSubmit: (payload: MessagePayload) => void;
}) {
  const Harness = () => {
    const [value, setValue] = React.useState("");
    const handleSubmit = React.useCallback((payload: MessagePayload) => {
      options.onSubmit(payload);
      setValue("");
    }, []);
    return (
      <CoreRegistriesProvider>
        <ViewportProvider>
          <ToastProvider>
            <PointerCapabilitiesProvider value={options.pointer ?? FINE_POINTER_SOURCE}>
              <ComposerKeyboardScopeProvider isPaneFocused isActiveComposer isCommandCenterTarget>
                <MessageInput
                  value={value}
                  onChangeText={setValue}
                  onSubmit={handleSubmit}
                  attachments={EMPTY_ATTACHMENTS}
                  cwd="/workspace"
                  attachmentMenuItems={EMPTY_MENU_ITEMS}
                  client={options.client ?? null}
                  onAddImages={options.onAddImages}
                  defaultSendBehavior="interrupt"
                  sendShortcut={options.sendShortcut ?? "enter"}
                  textReplacement={EMPTY_REPLACEMENT}
                />
              </ComposerKeyboardScopeProvider>
            </PointerCapabilitiesProvider>
          </ToastProvider>
        </ViewportProvider>
      </CoreRegistriesProvider>
    );
  };

  const tree = options.hardwareKeyboard ? (
    <HardwareKeyboardPresenceProvider value={options.hardwareKeyboard}>
      <Harness />
    </HardwareKeyboardPresenceProvider>
  ) : (
    <Harness />
  );

  return render(tree);
}

describe("MessageInput Enter-to-send across compact and desktop/touch capabilities", () => {
  beforeEach(() => {
    delete window.paseoDesktop;
  });

  afterEach(async () => {
    cleanup();
    delete window.paseoDesktop;
    await page.viewport(1280, 800);
  });

  it("submits on Enter and inserts newline on Shift+Enter in a narrow desktop web viewport (520px)", async () => {
    await page.viewport(520, 800);
    await expect.poll(() => Dimensions.get("window").width).toBe(520);

    const submitted: MessagePayload[] = [];
    renderComposer({ onSubmit: (payload) => submitted.push(payload) });

    const textbox = page.getByRole("textbox", { name: "Message agent..." });
    await textbox.click();
    await userEvent.type(textbox, "hello compact web");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect.element(textbox).toHaveValue("hello compact web\n");
    expect(submitted).toEqual([]);

    await userEvent.type(textbox, "second line");
    await userEvent.keyboard("{Enter}");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.text).toBe("hello compact web\nsecond line");
  });

  it("respects mod-enter in a narrow desktop web viewport (520px)", async () => {
    await page.viewport(520, 800);
    await expect.poll(() => Dimensions.get("window").width).toBe(520);

    const submitted: MessagePayload[] = [];
    renderComposer({ sendShortcut: "mod-enter", onSubmit: (payload) => submitted.push(payload) });

    const textbox = page.getByRole("textbox", { name: "Message agent..." });
    await textbox.click();
    await userEvent.type(textbox, "line 1");
    await userEvent.keyboard("{Enter}");
    await expect.element(textbox).toHaveValue("line 1\n");
    expect(submitted).toEqual([]);

    await userEvent.type(textbox, "line 2");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.text).toBe("line 1\nline 2");
  });

  it("inserts newline on Enter without submitting in a narrow touch-only mobile web viewport (390px)", async () => {
    await page.viewport(390, 800);
    await expect.poll(() => Dimensions.get("window").width).toBe(390);

    const submitted: MessagePayload[] = [];
    renderComposer({
      pointer: COARSE_POINTER_SOURCE,
      hardwareKeyboard: NO_HARDWARE_KEYBOARD,
      onSubmit: (payload) => submitted.push(payload),
    });

    const textbox = page.getByRole("textbox", { name: "Message agent..." });
    await textbox.click();
    await userEvent.type(textbox, "touch draft");
    await userEvent.keyboard("{Enter}");
    await expect.element(textbox).toHaveValue("touch draft\n");
    expect(submitted).toEqual([]);
  });

  // Keep Electron tests last: getIsElectron() latches true once window.paseoDesktop is observed.
  it("submits on Enter in a narrow Electron window even when pointer/hardware presence reports coarse", async () => {
    window.paseoDesktop = { platform: "linux" };
    await page.viewport(520, 800);
    await expect.poll(() => Dimensions.get("window").width).toBe(520);

    const submitted: MessagePayload[] = [];
    renderComposer({
      pointer: COARSE_POINTER_SOURCE,
      hardwareKeyboard: NO_HARDWARE_KEYBOARD,
      onSubmit: (payload) => submitted.push(payload),
    });

    const textbox = page.getByRole("textbox", { name: "Message agent..." });
    await textbox.click();
    await userEvent.type(textbox, "electron narrow");
    await userEvent.keyboard("{Enter}");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.text).toBe("electron narrow");
  });

  function connectedClient() {
    return {
      isConnected: true,
      subscribeRawMessages: () => () => {},
      subscribeConnectionStatus: () => () => {},
      on: () => () => {},
    } as unknown as DaemonClient;
  }

  it("ignores a late screenshot after the composer closes", async () => {
    let finish!: (png: Uint8Array) => void;
    const capture = new Promise<Uint8Array>((resolve) => {
      finish = resolve;
    });
    const invoke = vi.fn();
    window.paseoDesktop = { platform: "win32", dialog: { captureScreen: () => capture }, invoke };
    const onAddImages = vi.fn();
    const onSubmit = vi.fn();
    const view = renderComposer({ client: connectedClient(), onAddImages, onSubmit });
    const text = page.getByRole("textbox", { name: "Message agent..." });
    await userEvent.type(text, "Pending capture");
    const snip = page.getByTestId("message-input-screenshot");
    await snip.click();
    await text.click();
    await userEvent.keyboard("{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    view.unmount();
    finish(new Uint8Array([1, 2, 3]));
    await capture;
    expect(invoke).not.toHaveBeenCalledWith("write_attachment_bytes", expect.anything());
    expect(onAddImages).not.toHaveBeenCalled();
  });

  it("attaches a screenshot beside the plus button without submitting or replacing text", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const captureScreen = vi
      .fn(async (): Promise<Uint8Array | null> => bytes)
      .mockResolvedValueOnce(null);
    const invoke = vi.fn(async () => ({ path: "image.png", byteSize: bytes.length }));
    window.paseoDesktop = { platform: "win32", dialog: { captureScreen }, invoke };
    const client = connectedClient();
    const onAddImages = vi.fn();
    const onSubmit = vi.fn();
    const view = renderComposer({ client, onAddImages, onSubmit });
    const text = page.getByRole("textbox", { name: "Message agent..." });
    await userEvent.type(text, "Keep this draft");
    const snip = page.getByTestId("message-input-screenshot");
    const plus = view.getByTestId("message-input-attach-button");
    expect(snip.element().getBoundingClientRect().left).toBeGreaterThan(
      plus.getBoundingClientRect().left,
    );
    await snip.click();
    expect(captureScreen).toHaveBeenCalledOnce();
    expect(onAddImages).not.toHaveBeenCalled();
    await snip.click();
    await expect.poll(() => onAddImages.mock.calls.length).toBe(1);
    expect(invoke).toHaveBeenCalledWith(
      "write_attachment_bytes",
      expect.objectContaining({ bytes, extension: ".png" }),
    );
    expect(onAddImages).toHaveBeenCalledWith([
      expect.objectContaining({
        mimeType: "image/png",
        storageType: "desktop-file",
        fileName: expect.stringMatching(/^screenshot-.*\.png$/),
      }),
    ]);
    await expect.element(text).toHaveValue("Keep this draft");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
