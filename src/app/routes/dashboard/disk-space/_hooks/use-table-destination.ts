/** Dashboard scroll and keyboard focus for a single return to a table. */
import { useLayoutEffect, useRef } from "react";
/** A row hint survives re-keying, an index applies only to Back in the same list. */
export type Anchor = {
  hint: string | null;
  offset: number | null;
  index?: number;
  scrollOnly?: boolean;
};
/** A request to focus once the selected table has its real rows. */
export type Destination = { anchor: Anchor };

/** Record the row’s offset within the dashboard viewport. */
export function capture(row: HTMLElement | null): Anchor {
  return {
    hint: row?.dataset.hint ?? null,
    offset: row?.getBoundingClientRect().top ?? null,
  };
}

function focusDestination(root: HTMLElement, { anchor }: Destination) {
  const rows = [...root.querySelectorAll<HTMLElement>("[data-hint]")];
  const matches = rows.filter((row) =>
    anchor.index === undefined
      ? row.dataset.hint === anchor.hint
      : row.dataset.row === String(anchor.index)
  );
  const row = matches.length === 1 ? matches[0] : undefined;
  const heading = root.querySelector<HTMLElement>("h2");
  if (heading) heading.tabIndex = -1;
  const target = anchor.scrollOnly
    ? heading
    : (row?.querySelector<HTMLElement>(
        "button[aria-expanded]:not([aria-haspopup])"
      ) ??
      row ??
      heading);
  if (!target) return;
  const main = root.closest("main");
  target.focus({ preventScroll: true });
  if (row && main && anchor.offset !== null)
    main.scrollTop += row.getBoundingClientRect().top - anchor.offset;
  if (!row || (anchor.index === undefined && !anchor.scrollOnly))
    target.scrollIntoView?.({ block: "nearest" });
}

/** Wait for real rows before restoring focus. A held tree belongs to the previous folder. */
export function useTableDestination(
  destination: Destination | null,
  ready: boolean,
  clear: () => void
) {
  const card = useRef<HTMLDivElement>(null);
  const last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!destination || !ready || !card.current) return;
    if (
      document.activeElement === document.body ||
      card.current.contains(document.activeElement)
    )
      focusDestination(card.current, destination);
    clear();
  }, [destination, ready, clear]);
  return {
    card,
    remember: (target: HTMLElement) => {
      const row = target.closest<HTMLElement>("[data-hint]");
      if (row) last.current = row;
    },
    anchor: () => {
      if (last.current && card.current?.contains(last.current))
        return capture(last.current);
      const visible =
        card.current?.querySelectorAll<HTMLElement>("[data-hint]");
      const first =
        visible &&
        [...visible].find((row) => {
          const rect = row.getBoundingClientRect();
          return rect.bottom > 0 && rect.top < window.innerHeight;
        });
      return { ...capture(first ?? null), scrollOnly: true };
    },
    fileAnchor: (index: number) => ({
      ...capture(
        card.current?.querySelector<HTMLElement>(`tr[data-row="${index}"]`) ??
          null
      ),
      index,
    }),
  };
}
