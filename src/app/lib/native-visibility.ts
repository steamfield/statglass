/**
 * One reading of whether the native window can be seen, shared by everything
 * in the webview that follows it. The window is asked once; its events keep
 * the answer current after that.
 */
import type { Transport } from "@core/transport";

type VisibilitySource = Pick<Transport, "onWindowVisibility" | "windowVisible">;
type VisibilityListener = (visible: boolean) => void;

/** Wait before asking again after a failed read; doubles per failure. */
const FIRST_RETRY_MS = 250;
const MAX_RETRY_MS = 30_000;

/** The one read and event listener open on a transport, and who follows it. */
class NativeVisibility {
  /** Null until the window answers or sends its first event. */
  visible: boolean | null = null;
  readonly listeners = new Set<VisibilityListener>();
  private retry: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private closed = false;
  private unlisten: () => void = () => {};

  constructor(private readonly source: VisibilitySource) {
    this.connect();
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    this.unlisten();
  }

  private publish(visible: boolean) {
    if (this.closed) return;
    this.visible = visible;
    for (const listener of this.listeners) listener(visible);
  }

  /** An event is newer than any read still on its way, so it settles the read. */
  private settled() {
    return this.closed || this.visible !== null;
  }

  /**
   * Listens, then asks. A failed read starts both over: it also fails when
   * the listener is missing, and an answer alone would then never change.
   */
  private connect() {
    this.unlisten();
    this.unlisten = this.source.onWindowVisibility((visible) => {
      clearTimeout(this.retry);
      this.publish(visible);
    });
    this.source.windowVisible().then(
      (visible) => {
        if (!this.settled()) this.publish(visible);
      },
      (error: unknown) => {
        if (this.settled()) return;
        // Named for the query layer: its polls stay paused until this succeeds.
        console.error("[query] reading native window visibility", error);
        const delay = FIRST_RETRY_MS * 2 ** this.failures++;
        this.retry = setTimeout(
          () => this.connect(),
          Math.min(delay, MAX_RETRY_MS)
        );
      }
    );
  }
}

const open = new WeakMap<VisibilitySource, NativeVisibility>();

/**
 * Follows the native window's visibility until the returned stop. The
 * listener hears the current answer at once when it is known, otherwise as
 * soon as the window gives one. A failed read is logged and retried, and the
 * listener hears nothing meanwhile.
 */
export function watchNativeVisibility(
  source: VisibilitySource,
  listener: VisibilityListener
): () => void {
  const native = open.get(source) ?? new NativeVisibility(source);
  open.set(source, native);
  native.listeners.add(listener);
  if (native.visible !== null) listener(native.visible);
  return () => {
    if (!native.listeners.delete(listener) || native.listeners.size > 0) return;
    native.close();
    open.delete(source);
  };
}
