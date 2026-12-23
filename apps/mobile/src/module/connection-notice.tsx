/** A module page's connection line, with the age of its readings while it reconnects. */
import { useLabelWithAge } from "@/data/last-reading";
import { ModuleNotice } from "./module-notice";
import type { ModulePage } from "./use-module-page";

/** Shows the same words as the host page's connection pill. */
export function ConnectionNotice({
  connection,
}: Pick<ModulePage, "connection">) {
  const text = useLabelWithAge(
    connection.label,
    connection.lastReadingMs ?? null
  );
  return <ModuleNotice message={text} spokenMessage={connection.label} />;
}
