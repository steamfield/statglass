import type { HistoryPage } from "@core/generated/types";
import { COPY_POLL_MS, MINUTE_POLL_MS } from "./timing";

type Page = Pick<HistoryPage, "series" | "unsynced">;

const isEmpty = (page: Page) =>
  page.series.every((series) => series.points.length === 0);

/**
 * How soon to read a page again for history still being copied to this Mac, or false
 * when nothing is missing. A page read before the first rows landed is empty and names no
 * missing part, so an empty one counts while the host is sending.
 */
export function copyPollMs(
  page: Page | undefined,
  copying: boolean
): number | false {
  if (!page) return false;
  const missing = page.unsynced.length > 0;
  if (copying && (missing || isEmpty(page))) return COPY_POLL_MS;
  return missing ? MINUTE_POLL_MS : false;
}

/**
 * How long a page stays fresh: no time at all while it misses copied history or holds
 * none, so a chart that comes back into view shows what has landed since.
 */
export function copyStaleMs<T extends number | "static">(
  page: Page | undefined,
  complete: T
): T | 0 {
  return page && (page.unsynced.length > 0 || isEmpty(page)) ? 0 : complete;
}
