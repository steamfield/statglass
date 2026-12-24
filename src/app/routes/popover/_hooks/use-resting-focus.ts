import { type RefObject, useEffect } from "react";

/**
 * Keeps the popover from opening with a control focused. When the panel takes
 * key status WebKit focuses a control by itself: the first one, or the one
 * last used, which stays active while the panel is hidden. Either draws a
 * focus ring nobody asked for. Focus rests on `root` instead (it needs
 * `tabIndex={-1}`), so Tab still starts at the first control.
 */
export function useRestingFocus(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let frame = 0;
    const rest = () => root.current?.focus({ preventScroll: true });
    const onFocus = () => {
      rest();
      // WebKit can move focus just after it reports the window's.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(rest);
    };
    const onBlur = () => {
      cancelAnimationFrame(frame);
      rest();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, [root]);
}
