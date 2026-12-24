/**
 * Whether the window a live stream feeds can be seen. The document alone can't
 * say: `document.visibilityState` stays "visible" in a hidden Tauri window, so
 * the native window's answer counts too.
 */
import type { Transport } from "@core/transport";
import { watchNativeVisibility } from "~/lib/native-visibility";

/** The visibility a live session runs by, in the shape its deps take. */
export interface LiveVisibility {
  /** True while neither the document nor the native window is hidden. */
  visible(): boolean;
  /** Calls `listener` when `visible()` changes, until the returned stop. */
  onVisible(listener: (visible: boolean) => void): () => void;
}

/**
 * Combines document visibility with the native window's, which counts only
 * while there is a listener. The document decides alone until the native
 * window answers.
 */
export function createLiveVisibility(transport: Transport): LiveVisibility {
  let nativeVisible = true;
  const visible = () => document.visibilityState !== "hidden" && nativeVisible;

  function onVisible(listener: (visible: boolean) => void) {
    let reported = visible();
    const reportChange = () => {
      if (visible() === reported) return;
      reported = visible();
      listener(reported);
    };
    document.addEventListener("visibilitychange", reportChange);
    const stopNative = watchNativeVisibility(transport, (next) => {
      nativeVisible = next;
      reportChange();
    });
    return () => {
      document.removeEventListener("visibilitychange", reportChange);
      stopNative();
    };
  }

  return { visible, onVisible };
}
