import { afterEach, beforeEach, jest } from "@jest/globals";
import { mockAppState } from "./mock-app-state";

type Disposable = { dispose(): void };

/** Give this suite control of retry, polling and AppState changes. */
export function installTestClock(
  options?: Parameters<typeof jest.useFakeTimers>[0]
) {
  const transports = new Set<Disposable>();
  let changeState: ReturnType<typeof mockAppState>;

  beforeEach(() => {
    jest.useFakeTimers(options);
    changeState = mockAppState();
  });

  afterEach(() => {
    try {
      for (const transport of transports) transport.dispose();
    } finally {
      transports.clear();
      jest.useRealTimers();
    }
  });

  return {
    track<T extends Disposable>(transport: T): T {
      transports.add(transport);
      return transport;
    },
    changeAppState: (state: Parameters<typeof changeState>[0]) =>
      changeState(state),
  };
}
