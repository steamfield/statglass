import { ChartHistoryStatus } from "~/components/chart-history-status";

/** Reserve the ranked list or a short event preview until the first reply. */
export function PendingRows({ kind }: { kind: "apps" | "events" }) {
  const apps = kind === "apps";
  return (
    <>
      <ChartHistoryStatus loading quiet />
      {apps && <div aria-hidden className="h-4 w-16 rounded bg-track" />}
      <div aria-hidden className="flex flex-col gap-1">
        {(apps ? [1, 2, 3, 4, 5] : [1, 2, 3]).map((row) => (
          <div
            key={row}
            className={
              apps
                ? "flex h-[18px] items-center gap-2"
                : "flex h-6 items-center gap-2"
            }
          >
            <div
              className={
                apps ? "size-4 rounded bg-track" : "h-2 w-10 rounded bg-track"
              }
            />
            <div className="h-2 w-1/3 rounded bg-track" />
            {apps && <div className="ml-auto h-2 w-10 rounded bg-track" />}
          </div>
        ))}
      </div>
    </>
  );
}
