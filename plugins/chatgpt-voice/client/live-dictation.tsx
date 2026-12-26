import {
  type PluginClientContext,
  type PluginComposerItemProps,
  useActionHandler,
  useActionScope,
  useComposer,
} from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef } from "react";
import { View } from "react-native";
import { findComposer, interceptClicks, isDisabled } from "./web/composer-dom.js";
import { leaveComposer, toggleDictation } from "./web/dictation.js";
import { findLocalHost } from "./web/local-host.js";

export const TOGGLE_ACTION = "toggle";
export const COMPOSER_SCOPE = "composer";

/**
 * Draws nothing. It sits in each composer to reach its prompt, and takes over the clicks and the
 * shortcut of the microphone that Paseo already shows there.
 */
export function createLiveDictation(client: PluginClientContext) {
  return function LiveDictation({ theme, host }: PluginComposerItemProps) {
    const marker = useRef<View>(null);
    const toast = useToast();
    const composer = useComposer();
    const latest = useRef({ composer, theme, host, toast });
    latest.current = { composer, theme, host, toast };

    /** Returns false when Paseo's own dictation should handle the request. */
    const toggle = useCallback((clicked?: Node): boolean => {
      const element = marker.current as unknown as HTMLElement | null;
      const dom = element && findComposer(element);
      if (!dom || (clicked && !dom.microphone.contains(clicked))) return false;
      if (isDisabled(dom.microphone)) return false;
      toggleDictation({
        client,
        dom,
        theme: latest.current.theme,
        hostId: latest.current.host.id,
        composer: () => latest.current.composer,
        onError: (message) => latest.current.toast.error(message),
      });
      return true;
    }, []);

    const scope = useActionScope(COMPOSER_SCOPE);
    useActionHandler(TOGGLE_ACTION, () => (toggle() ? undefined : { handled: false }), { scope });

    useEffect(findLocalHost, []);
    useEffect(() => {
      const element = marker.current as unknown as HTMLElement | null;
      const root = element?.closest<HTMLElement>('[data-testid="message-input-root"]');
      const stopListening = interceptClicks(toggle);
      return () => {
        stopListening();
        if (root) leaveComposer(root);
      };
    }, [toggle]);

    return <View ref={marker} />;
  };
}
