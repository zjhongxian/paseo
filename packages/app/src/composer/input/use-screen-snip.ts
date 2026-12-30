import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { deleteAttachments, persistAttachmentFromBytes } from "@/attachments/service";
import type { ImageAttachment } from "@/composer/types";
import { useToast } from "@/contexts/toast-context";
import { getDesktopHost } from "@/desktop/host";

export function useScreenSnip({
  draftKey,
  cwd,
  onAddImages,
}: {
  draftKey: string | undefined;
  cwd: string;
  onAddImages: ((images: ImageAttachment[]) => void) | undefined;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const capture = getDesktopHost()?.dialog?.captureScreen;
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);

  // The system tool can outlive the draft that opened it.
  useLayoutEffect(() => () => request.current?.abort(), [draftKey, cwd]);

  const start = useCallback(async () => {
    if (!capture || !onAddImages || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      const bytes = await capture();
      if (!bytes || controller.signal.aborted) return;
      const image = await persistAttachmentFromBytes({
        bytes,
        mimeType: "image/png",
        fileName: `screenshot-${Date.now()}.png`,
      });
      if (controller.signal.aborted) {
        await deleteAttachments([image]);
        return;
      }
      onAddImages([image]);
    } catch {
      if (!controller.signal.aborted) toast.error(t("composer.errors.screenshotFailed"));
    } finally {
      request.current = null;
      setPending(false);
    }
  }, [capture, onAddImages, t, toast]);

  return { start: capture && onAddImages ? start : undefined, pending };
}
