import "react-native-gesture-handler/jestSetup";

import { commandError } from "@core/command-error";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import {
  openModule,
  setModuleClock,
  waitForLiveSubscriber,
} from "@test/helpers/module-screen";
import { act, screen, waitFor } from "@testing-library/react-native";
import { router } from "expo-router";

beforeEach(setModuleClock);

afterEach(() => {
  jest.useRealTimers();
});

test("full process interest ranks grouped apps, shows the top ten, and stops on blur", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const interest = jest.spyOn(transport, "setProcessInterest");
  await openModule(transport, "memory");
  await waitFor(() =>
    expect(interest).toHaveBeenCalledWith(
      MOCK_HOST_ID,
      true,
      { sort: [], limit: null, period_ms: null },
      expect.any(Number)
    )
  );
  expect(screen.getByLabelText("Waiting for live processes…")).toHaveProp(
    "accessibilityState",
    { busy: true }
  );
  await act(() => jest.advanceTimersByTimeAsync(1000));
  await act(() => transport.tick());
  const expected = [
    "Xcode",
    "com.docker.backend",
    "Safari",
    "Figma",
    "kernel_task",
    "node",
    "WindowServer",
    "Google Chrome",
    "Code",
    "mdworker_shared",
  ];
  await waitFor(() =>
    expect(
      screen.getAllByLabelText(new RegExp(`^(${expected.join("|")})$`))
    ).toHaveLength(10)
  );
  const rows = screen.getAllByLabelText(
    new RegExp(`^(${expected.join("|")})$`)
  );
  expect(rows).toEqual(expected.map((app) => screen.getByLabelText(app)));
  expect(screen.queryByLabelText("zsh")).not.toBeOnTheScreen();
  await act(() => router.push("/settings"));
  expect(await screen.findByText("Elsewhere")).toBeOnTheScreen();
  await waitFor(() =>
    expect(interest).toHaveBeenLastCalledWith(
      MOCK_HOST_ID,
      false,
      null,
      expect.any(Number)
    )
  );
});

test("Linux power reports that its host does not measure process energy", async () => {
  const transport = createMockTransport({
    scenarios: ["linux"],
    autoTick: false,
    historyRows: 2,
  });
  await openModule(transport, "power");
  await waitForLiveSubscriber(transport);
  await act(() => jest.advanceTimersByTimeAsync(1000));
  await act(() => transport.tick());
  expect(
    await screen.findByText(
      "Energy measurements are not available from this host."
    )
  ).toBeOnTheScreen();
  expect(screen.queryByText("0.0")).not.toBeOnTheScreen();
});

test("a failed process interest request reports the transport failure", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const error = {
    kind: "internal",
    message: "Process stream unavailable.",
  } as const;
  transport.failNext("setProcessInterest", error);
  await openModule(transport, "cpu");
  expect(
    await screen.findByRole("alert", {
      name: "Couldn’t load live processes. Process stream unavailable.",
    })
  ).toBeOnTheScreen();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(commandError(warn.mock.calls[0]?.[2])).toEqual(error);
});

test("a host that provides frames without processes shows their unavailable state", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const interest = jest
    .spyOn(transport, "setProcessInterest")
    .mockResolvedValue({ status: "ok", data: null });
  await openModule(transport, "cpu");
  await waitFor(() => expect(interest).toHaveBeenCalled());
  expect(screen.getByText("Waiting for live processes…")).toBeOnTheScreen();
  await act(() => jest.advanceTimersByTimeAsync(1000));
  await act(() => transport.tick());
  expect(
    await screen.findByText("Processes are not available from this host")
  ).toBeOnTheScreen();
});
