import type { LiveMsg } from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";

it("reports native window visibility independently of display-idle stream delivery", async () => {
  const transport = createMockTransport({ historyRows: 1 });
  const changed = vi.fn();
  const unsubscribe = transport.onWindowVisibility(changed);
  try {
    expect(await transport.windowVisible()).toBe(true);
    transport.setDisplayIdle(true);
    expect(await transport.windowVisible()).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    transport.setWindowVisible(false);
    expect(await transport.windowVisible()).toBe(false);
    expect(changed).toHaveBeenCalledExactlyOnceWith(false);
    transport.setDisplayIdle(false);
    expect(await transport.windowVisible()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
    transport.setWindowVisible(true);
    expect(changed).toHaveBeenLastCalledWith(true);
    unsubscribe();
    transport.setWindowVisible(false);
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
    transport.dispose();
  }
});

it("cancels a pending window resume on disposal", async () => {
  vi.useFakeTimers();
  const t = createMockTransport({
    scenarios: ["hidden-resume"],
    autoTick: false,
    historyRows: 1,
  });
  try {
    for (let i = 0; i < 11; i++) t.tick();
    expect(await t.windowVisible()).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    t.dispose();
    await vi.advanceTimersByTimeAsync(50);
    expect(vi.getTimerCount()).toBe(0);
    expect(await t.windowVisible()).toBe(false);
  } finally {
    t.dispose();
    vi.useRealTimers();
  }
});

it("drops a subscription still waiting out its latency on disposal", async () => {
  vi.useFakeTimers();
  const t = createMockTransport({ latencyMs: 800, historyRows: 1 });
  const messages: LiveMsg[] = [];
  try {
    const pending = t.subscribeLive(MOCK_HOST_ID, (msg) => messages.push(msg));
    await vi.advanceTimersByTimeAsync(400);
    t.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    await pending;
    expect(messages).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    t.dispose();
    vi.useRealTimers();
  }
});
