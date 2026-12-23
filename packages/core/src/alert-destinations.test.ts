import type { Destination } from "@core/generated/types";
import { describe, expect, it } from "vitest";
import {
  deliveryLabel,
  destinationAddress,
  generateTopic,
  sameAddress,
} from "./alert-destinations";

const AT = 1_800_000_000_000;
const timeOf = (ms: number) => (ms === AT ? "14:02" : `t${ms}`);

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

describe("deliveryLabel", () => {
  it("reads a delivery as Delivered at its time", () => {
    expect(
      deliveryLabel(
        { at_ms: AT, outcome: { kind: "delivered", status: 204 } },
        timeOf
      )
    ).toBe("Delivered 14:02");
  });

  it.each([
    ["HTTP 403", "http"],
    ["HTTP 500", "http"],
    ["Timed out after 10 s", "timed_out"],
    ["Could not connect", "connect_failed"],
    ["Server name not found", "name_not_found"],
    ["TLS error", "tls"],
    ["curl is not installed at /usr/bin/curl", "curl_missing"],
  ] as const)(
    "reads a failure as Failed at its time with %s",
    (detail, reason) => {
      expect(
        deliveryLabel(
          { at_ms: AT, outcome: { kind: "failed", reason, detail } },
          timeOf
        )
      ).toBe(`Failed 14:02 · ${detail}`);
    }
  );

  it("has no label before the first delivery", () => {
    expect(deliveryLabel(null, timeOf)).toBeNull();
  });
});

describe("destinationAddress", () => {
  it("shows the ntfy host and a topic cut to 4 characters", () => {
    expect(
      destinationAddress(
        ntfy(1, {
          kind: {
            type: "ntfy",
            server: "https://ntfy.sh",
            topic: "statglass-4f2a9kq7xm3b",
            token: "tk_example_secret",
          },
        })
      )
    ).toBe("ntfy.sh/stat…");
  });

  it("always elides the topic, and shows the host alone for a short topic", () => {
    const address = (topic: string, server = "https://ntfy.example.com/") =>
      destinationAddress(
        ntfy(1, { kind: { type: "ntfy", server, topic, token: null } })
      );
    expect(address("alerts")).toBe("ntfy.example.com/aler…");
    expect(address("abcde")).toBe("ntfy.example.com/abcd…");
    expect(address("abcd")).toBe("ntfy.example.com");
    expect(address("alerts", "http://ntfy.local:8080")).toBe(
      "ntfy.local/aler…"
    );
  });

  it("shows only a webhook's host, never its path or query", () => {
    expect(
      destinationAddress(
        webhook(1, "https://chat.example.com/hooks/T0/B0/private?key=abc")
      )
    ).toBe("chat.example.com");
  });

  it.each([
    ["a port", "https://chat.example.com:8443/hooks/x", "chat.example.com"],
    ["an IPv6 literal", "http://[::1]:8080/x", "[::1]"],
    ["credentials", "https://user:secret@chat.example.com/x", ""],
    ["an upper-case scheme", "HTTPS://chat.example.com/x", ""],
    ["no address yet", "", ""],
    ["an unclosed bracket", "http://[::1/secret", ""],
  ])("reads a webhook host from a URL with %s", (_, url, shown) => {
    expect(destinationAddress(webhook(1, url))).toBe(shown);
  });
});

describe("generateTopic", () => {
  it("is statglass- and 20 base32 characters from the random bytes", () => {
    const zeros = generateTopic((n) => new Uint8Array(n));
    const ones = generateTopic((n) => new Uint8Array(n).fill(0xff));
    for (const topic of [zeros, ones]) {
      expect(topic).toMatch(/^statglass-[a-z2-7]{20}$/);
    }
    expect(zeros).not.toBe(ones);
    let seed = 7;
    const counter = (n: number) =>
      Uint8Array.from({ length: n }, () => {
        seed = (seed * 31 + 11) % 256;
        return seed;
      });
    const a = generateTopic(counter);
    const b = generateTopic(counter);
    expect(a).toMatch(/^statglass-[a-z2-7]{20}$/);
    expect(a).not.toBe(b);
  });
});

describe("sameAddress", () => {
  const phone = ntfy(1);
  const hook: Destination = {
    ...ntfy(2),
    kind: { type: "webhook", url: "https://chat.example.com/hooks/1" },
  };
  const ntfyKind = (overrides: object) => ({ ...phone.kind, ...overrides });
  it.each([
    ["the same ntfy kind", phone.kind, true],
    ["another topic", ntfyKind({ topic: "statglass-other" }), false],
    ["another server", ntfyKind({ server: "https://ntfy.example" }), false],
    ["a token added", ntfyKind({ token: "tk_1" }), false],
    ["a webhook", hook.kind, false],
  ] as const)("compares %s with an ntfy kind", (_, kind, same) => {
    expect(sameAddress(phone.kind, kind as Destination["kind"])).toBe(same);
  });
  it("compares webhooks by URL", () => {
    expect(sameAddress(hook.kind, { ...hook.kind })).toBe(true);
    expect(
      sameAddress(hook.kind, {
        type: "webhook",
        url: "https://chat.example.com/x",
      })
    ).toBe(false);
    expect(sameAddress(hook.kind, phone.kind)).toBe(false);
  });
});
