/** Checks pairing actions at the code's expiry deadline. */
import type { PairingPreview } from "@core/generated/types";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { Preview } from "@/pairing/screens/preview";

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

async function showPreview(expires: number) {
  const offer: PairingPreview = {
    host_id: "builder",
    name: "Build host",
    os: "Linux",
    user: "statglass",
    targets: [{ route: "lan", host: "build.local" }],
    code: "ABC123",
    expires_ms: expires,
    can_hand_over: false,
  };
  const actions: string[] = [];
  await renderWithProviders(
    <Preview
      offer={offer}
      confirm={() => actions.push("confirm")}
      cancel={() => actions.push("cancel")}
    />
  );
  return actions;
}

const confirmButton = () => screen.getByRole("button", { name: "Confirm" });

test("disables Confirm at expiry while Cancel still works", async () => {
  const actions = await showPreview(Date.now() + 1250);
  await act(() => jest.advanceTimersByTimeAsync(1249));
  expect(screen.getByText("Expires in 1s")).toBeOnTheScreen();
  expect(confirmButton()).toBeEnabled();
  await act(() => jest.advanceTimersByTimeAsync(1));
  expect(confirmButton()).toBeDisabled();
  expect(
    screen.getByRole("alert", { name: "The pairing code expired." })
  ).toHaveTextContent("Code expired");
  await fireEvent.press(confirmButton());
  await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
  expect(actions).toEqual(["cancel"]);
});

test("rejects a press after the deadline even before a delayed timer runs", async () => {
  const expires = Date.now() + 2000;
  const actions = await showPreview(expires);
  jest.setSystemTime(expires + 1);
  await fireEvent.press(confirmButton());
  expect(actions).toEqual([]);
  expect(screen.getByText("Code expired")).toBeOnTheScreen();
  expect(confirmButton()).toBeDisabled();
});

test("opens an already expired offer with Confirm disabled", async () => {
  await showPreview(Date.now() - 1);
  expect(confirmButton()).toBeDisabled();
  expect(screen.getByText("Code expired")).toBeOnTheScreen();
});
