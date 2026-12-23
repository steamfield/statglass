import {
  ALERT_DESTINATION_LIMITS,
  type AlertDestinationsView,
  type Destination,
} from "@core/generated/types";
import fixtures from "@tests/fixtures/alert-destinations.json";
import { describe, expect, it } from "vitest";
import {
  createMockTransport,
  type MockTransportOptions,
} from "../mock-transport";

function transport(options: MockTransportOptions = {}) {
  return createMockTransport({ historyRows: 1, autoTick: false, ...options });
}

function ntfy(n: number, overrides: Partial<Destination> = {}): Destination {
  return {
    id: `de570000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    name: `Phone ${n}`,
    enabled: true,
    kind: {
      type: "ntfy",
      server: "https://ntfy.sh",
      topic: `statglass-topic-${n}`,
      token: null,
    },
    ...overrides,
  };
}

function webhook(n: number, url: string): Destination {
  return {
    id: `de580000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    name: `Chat ${n}`,
    enabled: true,
    kind: { type: "webhook", url },
  };
}

const messages: Readonly<Record<string, string>> =
  ALERT_DESTINATION_LIMITS.messages;

describe("shared destination validation", () => {
  it.each(fixtures)("$label", async ({ destination, error }) => {
    const t = transport();
    // The command also receives wire data whose kind the client does not know.
    const d = destination as Destination;
    const result = await t.saveAlertDestination(d);
    if (error === null) {
      expect(result).toEqual({ status: "ok", data: listed([d]) });
    } else {
      const message =
        error === "unknown_kind"
          ? "Unknown destination kind"
          : Object.hasOwn(messages, error)
            ? messages[error]
            : undefined;
      expect(message).toBeDefined();
      expect(result).toEqual({
        status: "error",
        error: { kind: "invalid_argument", message },
      });
      expect(await t.getAlertDestinations()).toEqual(listed([]));
    }
  });
});

function listed(destinations: Destination[]): AlertDestinationsView {
  return {
    destinations: destinations.map((destination) => ({
      destination,
      last: null,
    })),
    load_error: null,
  };
}

describe("mock alert destinations", () => {
  it("stores a destination and answers it back", async () => {
    const t = transport();
    expect(await t.getAlertDestinations()).toEqual(listed([]));
    const d = ntfy(1);
    expect(await t.saveAlertDestination(d)).toEqual({
      status: "ok",
      data: listed([d]),
    });
    expect(await t.getAlertDestinations()).toEqual(listed([d]));
  });

  it("replaces a destination with the same id in place", async () => {
    const t = transport();
    const a = ntfy(1);
    const b = webhook(2, "https://chat.example.com/hooks/2");
    await t.saveAlertDestination(a);
    await t.saveAlertDestination(b);
    const renamed = { ...a, name: "Renamed", enabled: false };
    expect(await t.saveAlertDestination(renamed)).toEqual({
      status: "ok",
      data: listed([renamed, b]),
    });
  });

  it("deletes a destination and refuses an unknown id", async () => {
    const t = transport();
    const a = ntfy(1);
    const b = ntfy(2);
    await t.saveAlertDestination(a);
    await t.saveAlertDestination(b);
    expect(await t.deleteAlertDestination(a.id)).toEqual({
      status: "ok",
      data: listed([b]),
    });
    expect(await t.deleteAlertDestination(a.id)).toEqual({
      status: "error",
      error: {
        kind: "invalid_argument",
        message: ALERT_DESTINATION_LIMITS.messages.unknown_id,
      },
    });
    expect(await t.getAlertDestinations()).toEqual(listed([b]));
  });

  it("refuses a ninth destination and keeps the saved list", async () => {
    const t = transport();
    const eight = Array.from(
      { length: ALERT_DESTINATION_LIMITS.max_destinations },
      (_, i) => ntfy(i + 1)
    );
    for (const d of eight) await t.saveAlertDestination(d);
    expect(await t.saveAlertDestination(ntfy(9))).toEqual({
      status: "error",
      error: {
        kind: "invalid_argument",
        message: ALERT_DESTINATION_LIMITS.messages.too_many,
      },
    });
    expect(await t.getAlertDestinations()).toEqual(listed(eight));
  });

  it("emits the new list after each save and delete", async () => {
    const t = transport();
    const seen: AlertDestinationsView[] = [];
    const stop = t.onAlertDestinationsChanged((view) => seen.push(view));
    const a = ntfy(1);
    await t.saveAlertDestination(a);
    await t.deleteAlertDestination(a.id);
    await t.saveAlertDestination(ntfy(2, { name: "" }));
    stop();
    await t.saveAlertDestination(ntfy(3));
    expect(seen).toEqual([listed([a]), listed([])]);
  });

  it("delivers a test message without saving the destination", async () => {
    const t = transport();
    const result = await t.testAlertDestination(ntfy(1));
    expect(result).toEqual({
      status: "ok",
      data: { kind: "delivered", status: 200 },
    });
    expect(await t.getAlertDestinations()).toEqual(listed([]));
  });

  it("fails test deliveries in the alert-delivery-fails scenario", async () => {
    const t = transport({ scenarios: ["alert-delivery-fails"] });
    const d = ntfy(1);
    await t.saveAlertDestination(d);
    const result = await t.testAlertDestination(d);
    expect(result).toEqual({
      status: "ok",
      data: { kind: "failed", reason: "http", detail: "HTTP 403" },
    });
    expect(await t.getAlertDestinations()).toEqual(listed([d]));
  });
});
