/** The report’s tab switch, navigation notices and volume-wide tables. */
import type { SpaceReport } from "@core/generated/types";
import type { ReactNode } from "react";
import { InlineMessage } from "~/components/inline-message";
import { SectionCard } from "~/components/section-card";
import { SegmentedControl } from "~/components/segmented-control";
import { Button } from "~/components/ui/button";
import type { Tab, useSpaceNavigation } from "../_hooks/use-space-navigation";
import type {
  useDeveloperFiles,
  useSpaceItemActions,
  useSpaceLargest,
} from "../_hooks/use-space-report";
import { DeveloperTable } from "./developer-files";
import { LargestFilesTable } from "./space-table";
/** The segmented table switch stays beside the current scope. */
export function TableCard({
  tab,
  onTab,
  scanning,
  folderName,
  developer,
  children,
}: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  scanning: boolean;
  folderName: string;
  developer: boolean;
  children: ReactNode;
}) {
  return (
    <SectionCard
      accent="disk"
      origin="tr"
      variant="default"
      title={
        tab === "developer"
          ? "Developer files on this volume"
          : tab === "largest"
            ? "Largest files on this volume"
            : `In ${folderName}`
      }
      headerAlign="center"
      aside={
        <SegmentedControl<Tab>
          options={[
            { value: "contents", label: "Contents" },
            { value: "largest", label: "Largest files", disabled: scanning },
            ...(developer
              ? [{ value: "developer" as const, label: "Developer files" }]
              : []),
          ]}
          value={tab}
          onChange={onTab}
          ariaLabel="Table"
        />
      }
      className="overflow-hidden"
    >
      {children}
    </SectionCard>
  );
}

type Navigation = ReturnType<typeof useSpaceNavigation>;
type Actions = ReturnType<typeof useSpaceItemActions>;
/** Report-scoped feedback stays beside the table. */
export function TableMessages({
  actions,
  nav,
  notice,
}: {
  actions: Actions;
  nav: Navigation;
  notice: string | null;
}) {
  return (
    <>
      {actions.error && (
        <InlineMessage tone="error">
          {actions.error}{" "}
          <button type="button" className="underline" onClick={actions.dismiss}>
            Dismiss
          </button>
        </InlineMessage>
      )}
      {nav.error && (
        <InlineMessage tone="error">
          {nav.error}{" "}
          <button type="button" className="underline" onClick={nav.cancel}>
            Dismiss
          </button>
        </InlineMessage>
      )}
      {nav.nearest && (
        <Button
          className="self-start"
          variant="outline"
          size="sm"
          onClick={nav.nearest.show}
        >
          Show nearest folder · {nav.nearest.name}
        </Button>
      )}
      {nav.back && (
        <Button
          className="self-start"
          variant="outline"
          size="sm"
          onClick={nav.back}
        >
          Back to Largest files
        </Button>
      )}
      {notice && <InlineMessage tone="status">{notice}</InlineMessage>}
    </>
  );
}
/** Volume-wide reads never depend on the breadcrumb. */
export function VolumeTables({
  tab,
  actions,
  nav,
  local,
  report,
  developer,
  largest,
  jump,
}: {
  tab: Tab;
  actions: Actions;
  nav: Navigation;
  local: boolean;
  report: SpaceReport | null;
  developer: ReturnType<typeof useDeveloperFiles>;
  largest: ReturnType<typeof useSpaceLargest>;
  jump: (index: number) => void;
}) {
  return (
    <>
      {tab === "developer" &&
        local &&
        report &&
        (developer.isError ? (
          <InlineMessage tone="error">
            Couldn’t load developer files. {developer.error.message}{" "}
            <button
              type="button"
              className="underline"
              onClick={() => void developer.refetch()}
            >
              Retry
            </button>
          </InlineMessage>
        ) : developer.data ? (
          <DeveloperTable
            report={report}
            summary={developer.data}
            sort={nav.sort}
          />
        ) : (
          <InlineMessage tone="status">Loading developer files…</InlineMessage>
        ))}
      {tab === "largest" &&
        (largest.data ? (
          <LargestFilesTable
            files={largest.data}
            actions={{
              ...actions,
              jump: local && report ? jump : undefined,
            }}
            sort={nav.sort}
          />
        ) : (
          <InlineMessage tone="status">
            {largest.isError
              ? "Couldn't load the largest files."
              : "Loading largest files…"}
          </InlineMessage>
        ))}
    </>
  );
}
