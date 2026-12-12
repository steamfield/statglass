/**
 * Behavior tests for persisting display units returned by pairing approvals
 * and preserving stored units when a host omits them.
 */
import type {
  PairedHost,
  PairingPreview,
  SharedUnits,
} from "@core/generated/types";
import type { CommandResult } from "@core/transport";
import { expect, jest, test } from "@jest/globals";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { useDisplayUnits } from "@/data/display-units";
import type { PhonePairing } from "@/data/pairing-seam";
import { type PhoneSettings, usePhoneSettings } from "@/data/phone-settings";
import { PairingFlow } from "@/pairing";
import { PairingProvider } from "@/session/pairing";

const GIB_BITS: SharedUnits = {
  memory: "binary",
  network: "bits_per_sec",
};

const press = (name: string) =>
  fireEvent.press(screen.getByRole("button", { name }));
const enter = (text: string) =>
  fireEvent.changeText(screen.getByLabelText("Pairing code"), text);

function offer(overrides: Partial<PairingPreview> = {}): PairingPreview {
  return {
    host_id: "mac-studio",
    name: "Mac Studio",
    os: "macOS",
    user: "statglass",
    targets: [{ route: "lan", host: "studio.local" }],
    code: "ABC234",
    expires_ms: Date.now() + 60_000,
    can_hand_over: false,
    ...overrides,
  };
}

function UnitsProbe() {
  const display = useDisplayUnits();
  const stored = usePhoneSettings((settings) => settings.units);
  return (
    <>
      <Text testID="display-units">
        {`${display.memory}:${display.network}`}
      </Text>
      <Text testID="stored-units">
        {stored ? `${stored.memory}:${stored.network}` : "none"}
      </Text>
    </>
  );
}

async function pairThroughFlow(
  pairing: PhonePairing,
  settings?: Partial<PhoneSettings>
) {
  const onPaired = jest.fn();
  const view = await renderWithProviders(
    <PairingProvider pairing={pairing}>
      <UnitsProbe />
      <PairingFlow onPaired={onPaired} onDone={jest.fn()} />
    </PairingProvider>,
    settings ? { settings } : undefined
  );
  return { view, onPaired };
}

async function pastePreviewAndConfirm(code: string) {
  await press("Paste code");
  await enter(code);
  await press("Preview host");
  await press("Confirm");
}

test("stores units from a Mac pairing reply and keeps them when a Linux agent sends none", async () => {
  const macReply = {
    preview: offer({ host_id: "mac-studio", name: "Mac Studio" }),
    paired: {
      status: "ok",
      data: {
        id: "mac-studio",
        name: "Mac Studio",
        offered: [],
        unavailable: [],
        units: GIB_BITS,
      },
    } satisfies CommandResult<PairedHost>,
  };
  const linuxReply = {
    preview: offer({
      host_id: "linux-box",
      name: "Build box",
      os: "Linux",
    }),
    paired: {
      status: "ok",
      data: {
        id: "linux-box",
        name: "Build box",
        offered: [],
        unavailable: [],
        units: null,
      },
    } satisfies CommandResult<PairedHost>,
  };
  let current: { preview: PairingPreview; paired: CommandResult<PairedHost> } =
    macReply;
  const pairing: PhonePairing = {
    previewPairing: jest.fn<PhonePairing["previewPairing"]>(async () => ({
      status: "ok",
      data: current.preview,
    })),
    pair: jest.fn<PhonePairing["pair"]>(async () => current.paired),
  };

  const { view, onPaired } = await pairThroughFlow(pairing);
  expect(screen.getByTestId("display-units")).toHaveTextContent(
    "decimal:bytes_per_sec"
  );
  expect(screen.getByTestId("stored-units")).toHaveTextContent("none");

  await pastePreviewAndConfirm("SGP1:mac");
  expect(screen.getByTestId("display-units")).toHaveTextContent(
    "binary:bits_per_sec"
  );
  expect(screen.getByTestId("stored-units")).toHaveTextContent(
    "binary:bits_per_sec"
  );
  expect(onPaired).toHaveBeenCalledWith(
    expect.objectContaining({ id: "mac-studio", units: GIB_BITS }),
    false
  );

  // Remount PairingFlow inside the same settings provider to pair a second host.
  current = linuxReply;
  await view.rerender(
    <PairingProvider pairing={pairing}>
      <UnitsProbe />
      <PairingFlow key="second" onPaired={onPaired} onDone={jest.fn()} />
    </PairingProvider>
  );

  await pastePreviewAndConfirm("SGP1:linux");
  expect(screen.getByTestId("display-units")).toHaveTextContent(
    "binary:bits_per_sec"
  );
  expect(screen.getByTestId("stored-units")).toHaveTextContent(
    "binary:bits_per_sec"
  );
  expect(onPaired).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "linux-box", units: null }),
    false
  );
});

async function cancelWhileWaiting() {
  const pending = Promise.withResolvers<CommandResult<PairedHost>>();
  const pairing: PhonePairing = {
    previewPairing: jest.fn<PhonePairing["previewPairing"]>(async () => ({
      status: "ok",
      data: offer(),
    })),
    pair: jest.fn<PhonePairing["pair"]>(() => pending.promise),
  };

  await pairThroughFlow(pairing);
  await pastePreviewAndConfirm("SGP1:mac");
  await press("Cancel");
  return pending;
}

test("stores the Mac's units when pairing is cancelled but the host still approves", async () => {
  const pending = await cancelWhileWaiting();
  await act(() =>
    pending.resolve({
      status: "ok",
      data: {
        id: "mac-studio",
        name: "Mac Studio",
        offered: [],
        unavailable: [],
        units: GIB_BITS,
      },
    })
  );

  expect(screen.getByTestId("stored-units")).toHaveTextContent(
    "binary:bits_per_sec"
  );
  expect(screen.getByTestId("display-units")).toHaveTextContent(
    "binary:bits_per_sec"
  );
});

test("stores nothing when pairing is cancelled and the host then refuses", async () => {
  const pending = await cancelWhileWaiting();
  await act(() =>
    pending.resolve({
      status: "error",
      error: { kind: "pairing", reason: "denied", message: "" },
    })
  );

  expect(screen.getByTestId("stored-units")).toHaveTextContent("none");
  expect(screen.getByTestId("display-units")).toHaveTextContent(
    "decimal:bytes_per_sec"
  );
});

test("keeps stored units when a pairing attempt fails", async () => {
  const pairing: PhonePairing = {
    previewPairing: jest.fn<PhonePairing["previewPairing"]>(async () => ({
      status: "ok",
      data: offer(),
    })),
    pair: jest.fn<PhonePairing["pair"]>(async () => ({
      status: "error",
      error: { kind: "pairing", reason: "denied", message: "" },
    })),
  };

  await pairThroughFlow(pairing, { units: GIB_BITS });
  await pastePreviewAndConfirm("SGP1:mac");

  expect(
    screen.getByRole("alert", {
      name: "The host declined the pairing request.",
    })
  ).toBeOnTheScreen();
  expect(screen.getByTestId("stored-units")).toHaveTextContent(
    "binary:bits_per_sec"
  );
  expect(screen.getByTestId("display-units")).toHaveTextContent(
    "binary:bits_per_sec"
  );
});
