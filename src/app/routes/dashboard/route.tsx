import type { RemoteHostRecord } from "@core/generated/types";
import {
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { Outlet, useLocation, useNavigate } from "react-router";
import { RangeNavigationProvider } from "~/hooks/use-range-navigation";
import { useRemoteHosts } from "~/hooks/use-remote-hosts";
import {
  DashboardShellContext,
  type DashboardShellState,
  OverviewPositions,
} from "~/lib/dashboard-shell";
import { HostClockContext } from "~/lib/host-clock";
import { useHostSelection } from "~/lib/host-selection";
import { usePageEntrance } from "~/lib/motion/page-entrance";
import { isSettingsPath } from "~/lib/settings-links";
import { useTransport } from "~/lib/transport-context";
import { HostStoreProvider, useHostId } from "~/stores/host-store";
import { useSampling } from "~/stores/live-selectors";
import { HostConnectionNotice } from "./_components/host-connection-notice";
import { HostUpdateNotice } from "./_components/host-update-notice";
import { LiveSidebar } from "./_components/live-sidebar";
import { StarPromptHost } from "./_components/star-prompt-host";
import { briefDropEndsMs, useBriefDrop } from "./_components/use-brief-drop";

/**
 * An open dashboard window follows `navigate-requested`: Rust sends it when
 * the popover or tray asks for a route (Settings, Processes) while the window
 * already exists. Only `/dashboard/...` routes are accepted.
 */
function useNavigateRequests() {
  const transport = useTransport();
  const navigate = useNavigate();
  useEffect(
    () =>
      transport.onNavigateRequested(({ route }) => {
        if (route === "/dashboard" || route.startsWith("/dashboard/")) {
          void navigate(route);
        } else {
          console.warn("[dashboard] ignored navigate-requested", { route });
        }
      }),
    [transport, navigate]
  );
}

/**
 * The shared main scroller opens detail pages at the top. On Overview,
 * restore the last position for this host before paint.
 */
function useDashboardScroll(ref: RefObject<HTMLElement | null>) {
  const { pathname } = useLocation();
  const host = useHostId();
  const positions = useContext(OverviewPositions);
  useLayoutEffect(() => {
    const main = ref.current;
    if (!main) return;
    if (pathname !== "/dashboard/overview") {
      main.scrollTop = 0;
      return;
    }
    main.scrollTop = positions?.get(host) ?? 0;
    const remember = () => {
      positions?.set(host, main.scrollTop);
    };
    main.addEventListener("scroll", remember);
    return () => main.removeEventListener("scroll", remember);
  }, [pathname, host, ref, positions]);
}

const localNow = () => Date.now();
function selectConnection(hosts: RemoteHostRecord[]) {
  return hosts.map((host) => ({
    config: host.config,
    os: host.os,
    status: {
      state: host.status.state,
      route: host.status.route,
      error: host.status.error,
      failure_kind: host.status.failure_kind,
      synced_through_ms: host.status.synced_through_ms,
      identity_changed: host.status.identity_changed,
      agent_update: host.status.agent_update,
    },
    briefDropEndsMs: briefDropEndsMs(host),
  }));
}

/** The notice also reads sync, last_seen, and clock facts; keep that subscription local. */
function ConnectionNotice({
  id,
  variant,
}: {
  id: string;
  variant: "banner" | "focal";
}) {
  const remote = useRemoteHosts((hosts) =>
    hosts.find((host) => host.config.id === id)
  ).data;
  return remote ? (
    <HostConnectionNotice remote={remote} variant={variant} />
  ) : null;
}

function isLinuxAlertsPage(
  pathname: string,
  os: RemoteHostRecord["os"] | undefined,
  selection: ReturnType<typeof useHostSelection>,
  hostId: string
) {
  if (pathname !== "/dashboard/alerts") return false;
  const saved = selection?.hosts.find(
    (host) => !host.is_local && host.id === hostId
  );
  return (os ?? saved?.info.os) === "linux";
}

/** Its report goes with the connection (D-117), so even a brief drop empties it. */
const DISK_SPACE_PAGE = "/dashboard/disk-space";

const LIVE_ONLY_PAGES: readonly string[] = [
  "/dashboard/processes",
  "/dashboard/containers",
  DISK_SPACE_PAGE,
];

/** A disconnected host leaves this page empty: it has no saved history, or the page shows none. */
function hasNothingToShow(
  { synced_through_ms }: Pick<RemoteHostRecord["status"], "synced_through_ms">,
  pathname: string
): boolean {
  return synced_through_ms === null || LIVE_ONLY_PAGES.includes(pathname);
}

/**
 * Dashboard window shell (plan 4.4): the 220 px sidebar under the overlay
 * title bar, and the scrolling page. Banners and focal remote-connection
 * states are provided through `DashboardShellContext` so each route's sticky
 * `PageHeader` stays pinned at `top: 0` aligned with the sidebar brand row
 * and never dims under `stale`.
 */
export default function DashboardLayout() {
  useNavigateRequests();
  const mainRef = useRef<HTMLElement>(null);
  useDashboardScroll(mainRef);
  const sampling = useSampling();
  const hostId = useHostId();
  const selection = useHostSelection();
  const local = selection?.hosts.find((host) => host.is_local);
  const transport = useTransport();
  const previousHost = useRef(hostId);
  useEffect(() => {
    const prior = previousHost.current;
    previousHost.current = hostId;
    if (prior === hostId || prior !== local?.id) return;
    void transport
      .diskSpaceForgetComparison(prior)
      .then((result) => {
        if (result.status === "error")
          console.warn("[disk-space] could not reset comparison", result.error);
      })
      .catch((error: unknown) =>
        console.error("[disk-space] reset failed", error)
      );
  }, [hostId, local?.id, transport]);
  const remote = useRemoteHosts(selectConnection).data?.find(
    (host) => host.config.id === hostId
  );
  const { pathname } = useLocation();
  const metricPage =
    !["/dashboard/hosts", "/dashboard/alerts"].includes(pathname) &&
    !isSettingsPath(pathname);
  const useSelectedHost =
    metricPage || isLinuxAlertsPage(pathname, remote?.os, selection, hostId);
  const hasRemote = remote !== undefined;
  const remoteDisconnected = hasRemote && remote.status.state !== "connected";
  const briefDrop = useBriefDrop(remote?.briefDropEndsMs ?? null);
  const useFocal =
    metricPage &&
    remoteDisconnected &&
    (!briefDrop || pathname === DISK_SPACE_PAGE) &&
    hasNothingToShow(remote.status, pathname);
  // A page opens on a new route, or another host on a host-scoped page.
  // Range, filter and Containers' view params keep the same header and
  // controls in place, so they never replay it.
  const pageRef = usePageEntrance<HTMLDivElement>(
    `${useSelectedHost ? hostId : ""}|${pathname}`
  );
  const stale =
    metricPage && ((sampling.stale && !sampling.paused) || remoteDisconnected);
  // Keep readable mirrored history crisp when a remote host is disconnected;
  // dim only live streams that went stale without a disconnect card explaining it.
  const dimBody =
    metricPage && sampling.stale && !sampling.paused && !remoteDisconnected;

  const shell = useMemo<DashboardShellState>(
    () => ({
      banners: metricPage ? (
        <>
          <HostUpdateNotice />
          {hasRemote && !useFocal && (
            <ConnectionNotice key={hostId} id={hostId} variant="banner" />
          )}
        </>
      ) : null,
      focalNotice:
        hasRemote && useFocal ? (
          <ConnectionNotice key={hostId} id={hostId} variant="focal" />
        ) : null,
      dimBody,
    }),
    [metricPage, hasRemote, useFocal, hostId, dimBody]
  );

  return (
    <RangeNavigationProvider>
      <div className="flex h-svh bg-background text-foreground">
        <LiveSidebar />
        <main
          ref={mainRef}
          data-stale={stale || undefined}
          className={`relative min-w-0 flex-1 overflow-y-auto px-3 pb-6 sm:px-6 ${pathname === "/dashboard/overview" ? "[overflow-anchor:none]" : ""}`}
        >
          <DashboardShellContext.Provider value={shell}>
            <div ref={pageRef}>
              {!useSelectedHost && local && local.id !== hostId ? (
                <HostClockContext.Provider value={localNow}>
                  <HostStoreProvider hostId={local.id}>
                    <Outlet />
                  </HostStoreProvider>
                </HostClockContext.Provider>
              ) : (
                <Outlet />
              )}
            </div>
          </DashboardShellContext.Provider>
        </main>
        <StarPromptHost hasFocalNotice={useFocal} />
      </div>
    </RangeNavigationProvider>
  );
}
