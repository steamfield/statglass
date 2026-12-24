/**
 * Which window visibility the live stream's watchdog goes by. A hidden Tauri
 * window keeps a visible document, so every case leaves the document visible
 * unless it says otherwise, and lets the channel go silent.
 */
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { act, render } from "@testing-library/react";
import { TransportProvider } from "~/lib/transport-context";
import { HostStoreProvider, useHost } from "./host-store";

/** Silence after which a visible 1 Hz stream is replaced. */
const RESUBSCRIBE_MS = 6000;
const HIDDEN_MS = 60_000;

let transport: MockTransport;

function Probe() {
  return <output>{useHost((s) => (s.stale ? "stale" : "current"))}</output>;
}

/** Mount the live store and give it one frame, after which nothing ticks. */
async function mountStreaming() {
  const view = render(
    <TransportProvider transport={transport}>
      <HostStoreProvider hostId={MOCK_HOST_ID}>
        <Probe />
      </HostStoreProvider>
    </TransportProvider>
  );
  await wait(1000);
  act(() => transport.tick());
  return view;
}

async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const subscribeCount = () =>
  transport.calls.filter((call) => call.command === "subscribe_live").length;

/** Hold back the native answer until the returned function gives it. */
function deferNativeAnswer() {
  let answer: (visible: boolean) => void = () => {};
  transport.windowVisible = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  return (visible: boolean) => act(async () => answer(visible));
}

describe("a live stream in a window the document calls visible", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    transport = createMockTransport({ autoTick: false });
  });
  afterEach(() => {
    transport.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not resubscribe while the native window is hidden, and starts again when shown", async () => {
    const { getByRole } = await mountStreaming();
    act(() => transport.setWindowVisible(false));
    await wait(HIDDEN_MS);
    expect(document.visibilityState).toBe("visible");
    expect(subscribeCount()).toBe(1);
    expect(getByRole("status")).toHaveTextContent("current");

    act(() => transport.setWindowVisible(true));
    await wait(RESUBSCRIBE_MS - 100);
    expect(subscribeCount()).toBe(1);
    await wait(100);
    expect(subscribeCount()).toBe(2);
  });

  it("does not resubscribe in a window that was hidden before the stream opened", async () => {
    transport.windowVisible = async () => false;
    await mountStreaming();
    await wait(HIDDEN_MS);
    expect(subscribeCount()).toBe(1);
  });

  it("goes by the document until the native answer arrives", async () => {
    const answerNative = deferNativeAnswer();
    await mountStreaming();
    await wait(RESUBSCRIBE_MS);
    expect(subscribeCount()).toBe(2);

    await answerNative(false);
    await wait(HIDDEN_MS);
    expect(subscribeCount()).toBe(2);
  });

  it("keeps a visibility event over an older native answer that lands after it", async () => {
    const answerNative = deferNativeAnswer();
    await mountStreaming();
    act(() => transport.setWindowVisible(false));
    await answerNative(true);
    await wait(HIDDEN_MS);
    expect(subscribeCount()).toBe(1);
  });

  it("goes by the document while the native read fails, and by the answer a retry gets", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("ipc closed");
    let failing = true;
    transport.windowVisible = async () => {
      if (failing) throw error;
      return false;
    };
    await mountStreaming();
    await wait(RESUBSCRIBE_MS);
    expect(console.error).toHaveBeenCalledWith(
      "[query] reading native window visibility",
      error
    );
    expect(subscribeCount()).toBe(2);

    failing = false;
    await wait(HIDDEN_MS);
    const whileHidden = subscribeCount();
    await wait(HIDDEN_MS);
    expect(subscribeCount()).toBe(whileHidden);
  });

  it("listens again after a failed read, so a later show is heard", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const listen = transport.onWindowVisibility;
    let attempts = 0;
    transport.onWindowVisibility = (listener) =>
      ++attempts === 1 ? () => {} : listen(listener);
    transport.windowVisible = async () => {
      if (attempts === 1) throw new Error("listen failed");
      return false;
    };
    await mountStreaming();
    await wait(HIDDEN_MS);
    expect(subscribeCount()).toBe(1);

    act(() => {
      transport.setWindowVisible(false);
      transport.setWindowVisible(true);
    });
    await wait(RESUBSCRIBE_MS);
    expect(subscribeCount()).toBe(2);
  });

  it("stops listening to the native window when it unmounts", async () => {
    let listeners = 0;
    const listen = transport.onWindowVisibility;
    transport.onWindowVisibility = (listener) => {
      const stop = listen(listener);
      listeners++;
      return () => {
        listeners--;
        stop();
      };
    };
    const view = await mountStreaming();
    expect(listeners).toBe(1);
    view.unmount();
    expect(listeners).toBe(0);
  });
});
