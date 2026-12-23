import type { CommandError, Gap, HistoryHealth } from "@core/generated/types";
import {
  clearHistoryFailure,
  collectingHeader,
  dedupeGaps,
  gapBands,
  gapLabel,
  historyHealthNotices,
  historyUnavailable,
  isCollecting,
  pendingToFirstRow,
  resetHistoryFailure,
} from "./history-state";

const at = (h: number, m: number) => new Date(2026, 9, 4, h, m).getTime();

const gap = (g: Partial<Gap>): Gap => ({
  start_ms: at(11, 2),
  end_ms: at(11, 31),
  module: null,
  reason: "sleep",
  ...g,
});

describe("gapLabel", () => {
  it("names a closed sleep gap with both times and says it is not interpolated", () => {
    expect(gapLabel(gap({}))).toBe("Asleep 11:02–11:31 · not interpolated");
  });

  it("names a closed sleep gap by its length in the duration style", () => {
    expect(gapLabel(gap({ end_ms: at(16, 17) }), "duration")).toBe(
      "Asleep 5h 15m · no samples"
    );
  });

  it("names an open sleep gap by its start in either style", () => {
    expect(gapLabel(gap({ end_ms: null }))).toBe("Asleep since 11:02");
    expect(gapLabel(gap({ end_ms: null }), "duration")).toBe(
      "Asleep since 11:02"
    );
  });

  it("labels each reason", () => {
    expect(gapLabel(gap({ reason: "app_not_running" }))).toBe(
      "StatGlass wasn’t running"
    );
    expect(gapLabel(gap({ reason: "paused" }))).toBe("Recording paused here");
    expect(gapLabel(gap({ reason: "module_disabled", module: "gpu" }))).toBe(
      "GPU sampling off"
    );
    expect(gapLabel(gap({ reason: "truncated" }))).toBe("History pruned");
    expect(gapLabel(gap({ reason: "source_offline" }))).toBe("Host offline");
  });

  it("names the agent on a Linux host", () => {
    const stopped = gap({ reason: "app_not_running" });
    expect(gapLabel(stopped, "clock", true)).toBe("Agent wasn’t running");
    expect(
      gapBands([stopped], at(11, 0), at(12, 0), { agent: true })[0]?.label
    ).toBe("Agent wasn’t running");
  });

  it("labels reasons newer than the bindings, and unknown ones generically", () => {
    const newer = (reason: string) => gap({ reason: reason as Gap["reason"] });
    expect(gapLabel(newer("clock_changed"))).toBe("Clock changed");
    expect(gapLabel(newer("write_failed"))).toBe("History write failed");
    expect(gapLabel(newer("stalled"))).toBe("Too busy to sample");
    expect(gapLabel(gap({ reason: "unknown" }))).toBe("No samples");
    expect(gapLabel(newer("from_a_future_build"))).toBe("No samples");
  });
});

describe("dedupeGaps", () => {
  it("merges the same gap returned by several pages, keeping the later end", () => {
    const merged = dedupeGaps([
      gap({}),
      gap({ start_ms: at(11, 2) + 3, end_ms: at(11, 40) }),
      gap({ reason: "paused" }),
    ]);
    expect(merged).toEqual([
      gap({ end_ms: at(11, 40) }),
      gap({ reason: "paused" }),
    ]);
  });

  it("lets an open gap win over a closed copy", () => {
    expect(dedupeGaps([gap({}), gap({ end_ms: null })])).toEqual([
      gap({ end_ms: null }),
    ]);
  });
});

describe("gapBands", () => {
  const gaps = [
    gap({ start_ms: at(10, 0), end_ms: at(10, 50) }),
    gap({ reason: "module_disabled", module: "gpu" }),
    gap({ reason: "module_disabled", module: "cpu" }),
    gap({ start_ms: at(11, 50), end_ms: null, reason: "paused" }),
  ];

  it("keeps host-wide gaps and this module's gaps, clipped to the range", () => {
    expect(
      gapBands(gaps, at(10, 40), at(12, 0), { module: "cpu" })
    ).toMatchObject([
      {
        fromMs: at(10, 40),
        toMs: at(10, 50),
        label: "Asleep 10:00–10:50 · not interpolated",
        module: null,
      },
      {
        fromMs: at(11, 2),
        toMs: at(11, 31),
        label: "CPU sampling off",
        module: "cpu",
      },
      {
        fromMs: at(11, 50),
        toMs: at(12, 0),
        label: "Recording paused here",
        module: null,
      },
    ]);
  });

  it("keeps every module's gaps when no module is given", () => {
    const bands = gapBands(gaps, at(10, 40), at(12, 0));
    expect(bands.map((b) => b.label)).toEqual([
      "Asleep 10:00–10:50 · not interpolated",
      "GPU sampling off",
      "CPU sampling off",
      "Recording paused here",
    ]);
  });

  it("drops gaps outside the range", () => {
    expect(gapBands([gap({})], at(12, 0), at(13, 0))).toEqual([]);
  });
});

describe("gapBands with history still to arrive", () => {
  const unsynced = { from_ms: at(10, 0), to_ms: at(12, 0) };
  const bands = (gaps: Gap[], from = at(9, 0), to = at(13, 0)) =>
    gapBands(gaps, from, to, { unsynced: [unsynced] }).map((b) => [
      b.label,
      b.fromMs,
      b.toMs,
    ]);

  it("marks the span as not synced yet, clipped to the range", () => {
    expect(bands([])).toEqual([["Not synced yet", at(10, 0), at(12, 0)]]);
    expect(bands([], at(11, 0), at(11, 30))).toEqual([
      ["Not synced yet", at(11, 0), at(11, 30)],
    ]);
    expect(bands([], at(12, 0), at(13, 0))).toEqual([]);
  });

  it("keeps a recorded gap's own label and fills in around it", () => {
    const paused = gap({
      start_ms: at(10, 30),
      end_ms: at(11, 0),
      reason: "paused",
    });
    expect(bands([paused])).toEqual([
      ["Not synced yet", at(10, 0), at(10, 30)],
      ["Recording paused here", at(10, 30), at(11, 0)],
      ["Not synced yet", at(11, 0), at(12, 0)],
    ]);
  });

  it("handles gaps that overlap each other and both ends of the span", () => {
    const paused = (from: number, to: number | null) =>
      gap({ start_ms: from, end_ms: to, reason: "paused" });
    const stalled = gap({
      start_ms: at(9, 45),
      end_ms: at(10, 40),
      reason: "stalled",
    });
    expect(
      bands([
        paused(at(9, 30), at(10, 20)),
        stalled,
        gap({ start_ms: at(11, 50), end_ms: null, reason: "source_offline" }),
      ])
    ).toEqual([
      ["Recording paused here", at(9, 30), at(10, 20)],
      ["Too busy to sample", at(9, 45), at(10, 40)],
      ["Not synced yet", at(10, 40), at(11, 50)],
      ["Host offline", at(11, 50), at(13, 0)],
    ]);
  });

  it("marks every missing stretch, around the hour that arrived first", () => {
    const spans = [
      { from_ms: at(9, 30), to_ms: at(11, 0) },
      { from_ms: at(12, 0), to_ms: at(12, 40) },
    ];
    expect(
      gapBands([], at(9, 0), at(13, 0), { unsynced: spans }).map((b) => [
        b.fromMs,
        b.toMs,
      ])
    ).toEqual([
      [at(9, 30), at(11, 0)],
      [at(12, 0), at(12, 40)],
    ]);
  });

  it("adds nothing when a gap covers the whole span or nothing is missing", () => {
    const covering = gap({ start_ms: at(9, 0), end_ms: at(13, 0) });
    expect(bands([covering])).toHaveLength(1);
    expect(gapBands([], at(9, 0), at(13, 0), { unsynced: [] })).toEqual([]);
  });
});

describe("isCollecting", () => {
  const from = at(0, 0);
  const to = at(24, 0);

  it("is collecting with no recorded sample", () => {
    expect(isCollecting(null, from, to)).toBe(true);
  });

  it("is collecting while under a quarter of the range is recorded", () => {
    expect(isCollecting(at(23, 56), from, to)).toBe(true);
    expect(isCollecting(at(18, 1), from, to)).toBe(true);
  });

  it("stops collecting once a quarter of the range is recorded", () => {
    expect(isCollecting(at(18, 0), from, to)).toBe(false);
    expect(isCollecting(at(0, 0) - 1, from, to)).toBe(false);
  });
});

describe("collectingHeader", () => {
  it("states the start and the rate", () => {
    expect(collectingHeader(at(22, 36), 1000)).toBe(
      "started 22:36 · 1 sample/s"
    );
    expect(collectingHeader(at(22, 36), 2000)).toBe(
      "started 22:36 · 1 sample/2s"
    );
  });
});

describe("historyUnavailable", () => {
  it("covers a store that never opened and one that failed a query", () => {
    expect(historyUnavailable({ kind: "history_unavailable" })).toEqual({
      message: "History is unavailable. Live values still work.",
      canReset: true,
    });
    expect(
      historyUnavailable({ kind: "store", message: "disk I/O error" })
    ).toEqual({
      message:
        "History is unavailable: disk I/O error. Live values still work.",
      canReset: false,
    });
  });

  it("says why by reason, and offers a reset except when locked", () => {
    const locked = historyUnavailable({
      kind: "history_unavailable",
      reason: { kind: "locked" },
    });
    expect(locked?.canReset).toBe(false);
    expect(locked?.message).toMatch(/another copy of StatGlass/);

    const tooNew = historyUnavailable({
      kind: "history_unavailable",
      reason: { kind: "too_new", found: 4, supported: 2 },
    });
    expect(tooNew).toEqual({
      message:
        "History was written by a newer version of StatGlass (format 4; this version reads up to 2). Live values still work.",
      canReset: true,
    });

    const damaged = historyUnavailable({
      kind: "history_unavailable",
      reason: { kind: "corrupt", message: "malformed" },
    });
    expect(damaged).toEqual({
      message: "The history file is damaged. Live values still work.",
      canReset: true,
    });

    expect(
      historyUnavailable({
        kind: "history_unavailable",
        reason: { kind: "failed", message: "permission denied" },
      })
    ).toEqual({
      message:
        "History is unavailable: permission denied. Live values still work.",
      canReset: true,
    });
  });

  it("maps the store's own corrupt and too-new errors like the reasons", () => {
    expect(historyUnavailable({ kind: "store_corrupt", message: "x" })).toEqual(
      historyUnavailable({
        kind: "history_unavailable",
        reason: { kind: "corrupt", message: "y" },
      })
    );
    expect(
      historyUnavailable({ kind: "store_too_new", found: 4, supported: 2 })
    ).toEqual(
      historyUnavailable({
        kind: "history_unavailable",
        reason: { kind: "too_new", found: 4, supported: 2 },
      })
    );
  });

  it("reads a reason a newer engine added as unavailable, with a reset", () => {
    const error = {
      kind: "history_unavailable",
      reason: { kind: "quarantined" },
    } as unknown as CommandError;
    expect(historyUnavailable(error)).toEqual({
      message: "History is unavailable. Live values still work.",
      canReset: true,
    });
  });

  it("is null for errors that are not about history being unavailable", () => {
    expect(historyUnavailable({ kind: "unknown_host", host: "h" })).toBeNull();
    expect(
      historyUnavailable({ kind: "store_busy", message: "locked" })
    ).toBeNull();
  });
});

describe("clearHistoryFailure", () => {
  it("says nothing was deleted only when Rust answered with an error", () => {
    expect(clearHistoryFailure({ kind: "store", message: "io" })).toBe(
      "Couldn't clear history. Nothing was deleted."
    );
    expect(clearHistoryFailure(new Error("ipc closed"))).toBe(
      "Couldn't confirm history was cleared. Check its size on disk."
    );
  });
});

describe("resetHistoryFailure", () => {
  it("tells the user to quit the other StatGlass when the file is held", () => {
    expect(resetHistoryFailure({ kind: "store_busy", message: "busy" })).toBe(
      "Another copy of StatGlass has the history file open. Quit it and try again."
    );
    expect(
      resetHistoryFailure({
        kind: "history_unavailable",
        reason: { kind: "locked" },
      })
    ).toMatch(/Quit it/);
    expect(resetHistoryFailure({ kind: "internal", message: "panic" })).toBe(
      "Couldn't reset history."
    );
  });
});

describe("historyHealthNotices", () => {
  const healthy: HistoryHealth = {
    low_disk_paused: false,
    trimmed_before_ms: null,
    trimmed_limit_bytes: null,
    cap_met: true,
  };
  const trimmedAt = at(9, 30);
  const trimmed: HistoryHealth = {
    ...healthy,
    trimmed_before_ms: trimmedAt,
    trimmed_limit_bytes: 150_000_000,
  };

  it("says nothing when history is fine", () => {
    expect(historyHealthNotices(healthy)).toEqual([]);
    expect(historyHealthNotices(healthy, at(0, 0))).toEqual([]);
  });

  it("warns while the disk is almost full, on every view", () => {
    const notices = historyHealthNotices({ ...healthy, low_disk_paused: true });
    expect(notices).toHaveLength(1);
    expect(notices[0]?.kind).toBe("warning");
    expect(notices[0]?.text).toMatch(/^History paused: disk almost full\./);
    expect(
      historyHealthNotices({ ...healthy, low_disk_paused: true }, at(10, 0))
    ).toHaveLength(1);
  });

  it("explains a trim as info, with the limit it stayed under", () => {
    expect(historyHealthNotices(trimmed)).toEqual([
      {
        kind: "info",
        text: "History trimmed to stay under 150 MB. It starts Oct 4 09:30.",
      },
    ]);
    expect(
      historyHealthNotices({
        ...trimmed,
        trimmed_limit_bytes: 1_000_000_000,
      })[0]?.text
    ).toContain("under 1 GB");
  });

  it("mentions a trim only on a chart that reaches back past it", () => {
    // A range starting after the trim point shows all the history there is.
    expect(historyHealthNotices(trimmed, trimmedAt + 1)).toEqual([]);
    expect(historyHealthNotices(trimmed, trimmedAt)).toEqual([]);
    expect(historyHealthNotices(trimmed, trimmedAt - 1)).toHaveLength(1);
  });

  it("warns when even one day does not fit", () => {
    const notices = historyHealthNotices(
      { ...trimmed, cap_met: false },
      at(12, 0)
    );
    expect(notices).toEqual([
      {
        kind: "warning",
        text: "History is over 150 MB even with only the last day kept.",
      },
    ]);
  });
});

it("suppresses only captions for original closed pauses shorter than five seconds", () => {
  const paused = (duration: number | null) => ({
    start_ms: 10_000,
    end_ms: duration === null ? null : 10_000 + duration,
    reason: "paused" as const,
    module: null,
  });
  for (const [duration, shown] of [
    [4_999, false],
    [5_000, true],
    [5_001, true],
    [null, false],
  ] as const) {
    const bands = gapBands([paused(duration)], 12_000, 14_000);
    expect(bands).toHaveLength(1);
    expect(bands[0]).toMatchObject({
      fromMs: 12_000,
      toMs: 14_000,
      closedDurationMs: duration,
      reason: "paused",
      showCaption: shown,
    });
  }
});

describe("history still being copied", () => {
  const from = at(9, 0);
  const to = at(13, 0);
  const unsynced = [{ from_ms: at(9, 0), to_ms: at(12, 0) }];

  it("is loading while the host sends it, and missing once it stops", () => {
    const [copying] = gapBands([], from, to, { unsynced, copying: true });
    expect(copying).toMatchObject({ label: "Loading history", pending: true });
    const [stopped] = gapBands([], from, to, { unsynced });
    expect(stopped?.label).toBe("Not synced yet");
    expect(stopped?.pending).toBeUndefined();
  });

  it.each([
    ["ends where the drawn data starts", at(12, 30), [at(12, 30)]],
    ["is gone once data fills the chart", at(9, 0), []],
    ["stays put while nothing is drawn", null, [at(12, 0)]],
  ])("%s", (_name, firstMs, ends) => {
    const bands = gapBands([], from, to, { unsynced, copying: true });
    expect(pendingToFirstRow(bands, firstMs).map((b) => b.toMs)).toEqual(ends);
  });

  it("keeps a recorded gap's own band inside the loading part", () => {
    const sleep = {
      start_ms: at(10, 0),
      end_ms: at(10, 30),
      module: null,
      reason: "sleep" as const,
    };
    const bands = gapBands([sleep], from, to, { unsynced, copying: true });
    expect(
      pendingToFirstRow(bands, at(12, 30)).map((b) => [
        b.pending === true,
        b.fromMs,
        b.toMs,
      ])
    ).toEqual([
      [true, at(9, 0), at(10, 0)],
      [false, at(10, 0), at(10, 30)],
      [true, at(10, 30), at(12, 30)],
    ]);
  });

  it("leaves a hole after older data where it is", () => {
    const hole = [{ from_ms: at(11, 0), to_ms: at(12, 0) }];
    const bands = gapBands([], from, to, { unsynced: hole, copying: true });
    expect(pendingToFirstRow(bands, at(9, 0))).toEqual(bands);
  });
});
