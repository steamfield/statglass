/** One-shot navigation within a retained report and across local rescans. */
import type {
  SpaceFile,
  SpaceLocation,
  SpaceSubtree,
} from "@core/generated/types";
import { unwrap } from "@core/transport";
import type { OnChangeFn, SortingState } from "@tanstack/react-table";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { spaceErrorText } from "~/hooks/use-disk-space";
import { useTransport } from "~/lib/transport-context";
import { useHostId } from "~/stores/host-store";
import {
  type Anchor,
  capture,
  type Destination,
} from "./use-table-destination";

/** The volume-wide tabs share the treemap but have independent sort orders. */
export type Tab = "contents" | "largest" | "developer";
/** Controlled ordering for the active table. */
export type TableSort = {
  sorting: SortingState;
  onSortingChange: OnChangeFn<SortingState>;
};
/** Cross-report hints carry no node or file IDs. */
export type ReturnPlace = {
  parts: string[];
  tab: Tab;
  sorting: SortingState;
  anchor: Anchor;
};
const initialSorts: Record<Tab, SortingState> = {
  contents: [],
  largest: [],
  developer: [{ id: "size", desc: true }],
};
type Jump = { location: SpaceLocation; back: Anchor; name: string };
async function locateFile(
  transport: ReturnType<typeof useTransport>,
  host: string,
  report: number,
  file: SpaceFile,
  anchor: Anchor
) {
  const location = await unwrap(
    transport.diskSpaceLocate(host, report, [], file.index)
  );
  const jump = { name: file.name, location, back: anchor };
  if (location.exact) return jump;
  const tree = await unwrap(
    transport.diskSpaceSubtree(host, report, location.node)
  );
  return { ...jump, folderName: tree.folder.name };
}

function useRestore(
  report: number,
  place: ReturnPlace | null,
  consume: () => void,
  apply: (place: ReturnPlace, found: SpaceLocation) => void,
  fail: (message: string) => void,
  sequence: { current: number }
) {
  const host = useHostId();
  const transport = useTransport();
  useEffect(() => {
    if (!place) return;
    const request = ++sequence.current;
    void unwrap(
      transport.diskSpaceLocate(host, report, place.parts, null)
    ).then(
      (found) => {
        if (request === sequence.current) {
          apply(place, found);
          consume();
        }
      },
      (error) => {
        if (request === sequence.current) {
          fail(spaceErrorText(error));
          consume();
        }
      }
    );
    return () => {
      sequence.current++;
    };
  }, [place, report, host, transport, apply, consume, fail, sequence]);
}

/** Resolve the native parent, never a displayed (possibly abbreviated) path. */
export function useSpaceNavigation(
  report: number,
  scanning: boolean,
  restore: ReturnPlace | null,
  onNavigate: () => void
) {
  const transport = useTransport();
  const host = useHostId();
  const [params] = useSearchParams();
  const [folder, setFolder] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>(() =>
    !scanning && params.get("tab") === "largest" ? "largest" : "contents"
  );
  const [sorts, setSorts] = useState(initialSorts);
  const [location, setLocation] = useState<SpaceLocation | null>(null);
  const [destination, setDestination] = useState<Destination | null>(null);
  const [back, setBack] = useState<Anchor | null>(null);
  const [offer, setOffer] = useState<(Jump & { folderName: string }) | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  const sequence = useRef(0);
  const cancel = useCallback(() => {
    sequence.current++;
    onNavigate();
    setOffer(null);
    setError(null);
    setDestination(null);
  }, [onNavigate]);
  useEffect(
    () => () => {
      sequence.current++;
    },
    []
  );
  const apply = useCallback((place: ReturnPlace, found: SpaceLocation) => {
    setFolder(found.node);
    setTab(place.tab);
    setSorts((prev) => ({ ...prev, [place.tab]: place.sorting }));
    setLocation(found);
    setMissing(!found.exact);
    setDestination({
      anchor:
        found.exact || place.tab !== "contents" ? place.anchor : capture(null),
    });
  }, []);
  useRestore(report, restore, onNavigate, apply, setError, sequence);
  const open = useCallback(
    (node: number | null) => {
      cancel();
      setFolder(node);
      setTab("contents");
      setLocation(null);
      setMissing(false);
      setFile(null);
    },
    [cancel]
  );
  function show(jump: Jump) {
    open(jump.location.node);
    setBack(jump.back);
    setLocation(jump.location);
    if (jump.location.exact) {
      setFile(jump.name);
      setDestination({
        anchor: { hint: JSON.stringify(["file", jump.name]), offset: null },
      });
    } else setDestination({ anchor: capture(null) });
  }
  const jumpTo = async (file: SpaceFile, anchor: Anchor) => {
    cancel();
    const request = sequence.current;
    try {
      const result = await locateFile(transport, host, report, file, anchor);
      if (request !== sequence.current) return;
      if ("folderName" in result) setOffer(result);
      else show(result);
    } catch (cause) {
      if (request === sequence.current) setError(spaceErrorText(cause));
    }
  };
  function select(next: Tab) {
    cancel();
    setTab(next);
    setBack(null);
    setFile(null);
  }
  const sort: TableSort = {
    sorting: sorts[tab],
    onSortingChange: (update) => {
      cancel();
      setSorts((prev) => ({
        ...prev,
        [tab]: typeof update === "function" ? update(prev[tab]) : update,
      }));
    },
  };
  return {
    folder,
    tab,
    sort,
    open,
    select,
    location,
    missing,
    file,
    error,
    cancel,
    destination,
    clearDestination: () => setDestination(null),
    jumpTo,
    nearest: offer && { name: offer.folderName, show: () => show(offer) },
    back:
      back &&
      (() => {
        select("largest");
        setDestination({ anchor: back });
      }),
  };
}

/** Explain a folded match without treating a duplicate display name as unique. */
export function fileNotice(
  tree: SpaceSubtree | undefined,
  file: string | null
) {
  if (!tree || file === null) return null;
  const rows = tree.children.filter(
    (row) => row.kind === "file" && row.name === file
  );
  if (!rows.length) return "Included in smaller items.";
  return rows.length > 1 ? "More than one file has this name." : null;
}
