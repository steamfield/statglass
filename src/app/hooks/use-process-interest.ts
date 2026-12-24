import { FULL_TABLE, type ProcessView } from "@core/process-interest";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useHost, useHostStore } from "~/stores/host-store";

/**
 * Ask Rust for the process rows the calling component shows while it is
 * mounted (`set_process_interest`, plan 6.3, D-066). Each consumer passes
 * its own view; the window's `ProcessInterest` sends the union of all of
 * them, tied to the live subscription's stream, so a page reload or
 * resubscribe never leaves interest behind. Rust drops it while the window
 * is hidden and restores it when shown. `null` asks for nothing.
 */
export function useProcessInterest(view: ProcessView | null = FULL_TABLE) {
  const interest = useHostStore().getState().processInterest;
  const [id] = useState(() => Symbol("process-interest"));
  // By value: a view rebuilt each render with the same fields is no change.
  const key = view === null ? null : JSON.stringify(view);
  useEffect(() => {
    if (key === null) return;
    interest.set(id, JSON.parse(key) as ProcessView);
    return () => interest.remove(id);
  }, [interest, id, key]);
}

/**
 * Whether process rows can carry network rates (`process_network`, D-081).
 * False until capabilities arrive and when NetworkStatistics is missing:
 * the network columns and lists stay hidden.
 */
export function useProcessNetwork(): boolean {
  return useHost((s) => s.capabilities?.process_network === true);
}

/**
 * Whether process rows can carry GPU time (`process_gpu`, D-085). False
 * until capabilities arrive and when the GPU's registry clients cannot be
 * read: the GPU columns and lists stay hidden.
 */
export function useProcessGpu(): boolean {
  return useHost((s) => s.capabilities?.process_gpu === true);
}

/**
 * Whether process rows carry energy impact (`process_energy`), idle wakeups
 * (`process_wakeups`) and measured disk rates (`process_disk_io`). A Linux
 * agent has no energy or wakeups, and no disk rates when it cannot read
 * other users' `/proc/<pid>/io` (D-116); its rows hold zeros the columns
 * must not show. Each defaults to true, as Rust decodes an older sender, so
 * a Mac's columns show before capabilities arrive.
 */
export function useProcessColumnCaps(): {
  energy: boolean;
  wakeups: boolean;
  diskIo: boolean;
} {
  return useHost(
    useShallow((s) => ({
      energy: s.capabilities?.process_energy !== false,
      wakeups: s.capabilities?.process_wakeups !== false,
      diskIo: s.capabilities?.process_disk_io !== false,
    }))
  );
}

/** The latest process rows, or `null` before the first batch. */
export function useProcessRows() {
  return useHost((s) => s.processes?.rows ?? null);
}
