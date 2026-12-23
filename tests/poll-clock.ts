import { act } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";

/** Step interval polls while query notifications and user events can still run. */
export function installPollClock(intervalMs = 1000) {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return (periods = 1) =>
    act(() => vi.advanceTimersByTimeAsync(periods * intervalMs));
}
