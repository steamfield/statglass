/**
 * The seam between the frontend and Rust. Everything the UI reads or writes
 * goes through a `Transport`: `tauriTransport` in the app (generated bindings
 * plus a Tauri Channel per live subscription), `createMockTransport` in the
 * browser dev server, Vitest and Playwright (see mock-transport.ts).
 *
 * Command results keep tauri-specta's `{ status, data | error }` shape so
 * callers branch on `status` instead of catching (error-handling.md).
 */
import type {
  AlertDestinationsView,
  AlertRule,
  ByteCount,
  Capabilities,
  CapabilitiesChanged,
  CliLinkStatus,
  CommandError,
  DeliveryOutcome,
  Destination,
  DeveloperFiles,
  DeviceIntentInfo,
  DiskIoDevices,
  DiskIoPage,
  DiskIoRequest,
  DockerComparisonPage,
  DockerComparisonRequest,
  DockerContainer,
  DockerContainerAction,
  DockerEngine,
  DockerEventsPage,
  DockerEventsRequest,
  DockerHistoryPage,
  DockerHistoryRequest,
  DockerLogBatch,
  DockerLogsRequest,
  DockerRetainedPage,
  DockerRetainedRequest,
  DockerRuntimeKind,
  DockerSettings,
  DockerSnapshot,
  DockerStorageOperation,
  DockerStorageReview,
  DockerStorageSelection,
  DockerStorageView,
  Edition,
  Event,
  EventRecorded,
  ExportOutcome,
  ExportRequest,
  HandoverOffer,
  HeatmapDay,
  HeatmapRequest,
  HistoricalUsageReply,
  HistoricalUsageRequest,
  HistoryGrowth,
  HistoryHealth,
  HistoryHealthChanged,
  HistoryPage,
  HistoryRequest,
  HostAddressesInfo,
  HostDemand,
  HostHistoryPage,
  HostHistoryRequest,
  HostId,
  HostRecord,
  HostSamples,
  HostSamplesRequest,
  HostsChanged,
  HostVitals,
  ListenerAction,
  ListenerSnapshot,
  LiveMsg,
  Millis,
  NavigateRequested,
  NetworkByApp,
  PairedDeviceInfo,
  PairingOffer,
  PairingState,
  PairingStatus,
  ProcessesAt,
  ProcessView,
  RemoteAlertRules,
  RemoteHostConfig,
  RemoteHostPreparation,
  RemoteHostRecord,
  RemoteHostsChanged,
  RemoteSshConfigStatus,
  RemoteSshHostTrust,
  RemoteUpdateStatus,
  RrJob,
  RulesRevision,
  SensorDump,
  SeriesSelector,
  SeriesStats,
  SettingsChanged,
  SettingsPatch,
  SettingsSnapshot,
  SpaceFile,
  SpaceHighlights,
  SpaceLocation,
  SpaceReport,
  SpaceScanStatus,
  SpaceSubtree,
  SpaceTarget,
  SpaceVolume,
  StarPromptAction,
  StarPromptStatus,
  SubscriptionInfo,
  UpdateStatus,
  UsageByApp,
  UsageKey,
  UsageProcessReply,
  UsageProcessRequest,
  UsageSeries,
  WindowAppearance,
  WindowAppearanceChanged,
} from "@core/generated/types";
import type { ProcessSignalResult, SignalKind } from "../process-signal";

export type CommandResult<T> =
  | { status: "ok"; data: T }
  | { status: "error"; error: CommandError };

/** Calls shared by the phone's native and mock transports. */
export interface PhoneQueries {
  hostHistory(
    request: HostHistoryRequest
  ): Promise<CommandResult<HostHistoryPage>>;
  networkAddresses(host: HostId): Promise<CommandResult<HostAddressesInfo>>;
  /** Raw live-ring rows for a module's series since a time (D-165); `remote_unsupported` from older hosts. */
  recentSamples(
    request: HostSamplesRequest
  ): Promise<CommandResult<HostSamples>>;
  setDemand(demand: HostDemand[]): Promise<CommandResult<null>>;
  pairingState(): Promise<CommandResult<PairingState>>;
}

export type Unsubscribe = () => void;

/** What a window asks of its live channel (`subscribe_live`, D-066). */
export interface LiveOptions {
  /** Ring history to send, ms (Rust default 60 s, at most an hour). */
  backfillMs?: number;
  /**
   * The series the window draws; the channel carries only those (Rust
   * projects layouts, rows and frames). Omitted: every series.
   */
  series?: readonly SeriesSelector[];
  /** At most one frame per this many ms. Omitted: every tick. */
  minPeriodMs?: number;
}

export interface LiveSubscription {
  info: CommandResult<SubscriptionInfo>;
  /** Stop delivering messages to this callback. */
  unsubscribe: Unsubscribe;
}

export interface Transport {
  readonly kind: "tauri" | "mock";
  /** The window label (`popover`, `dashboard`, `onboarding`). */
  windowLabel(): string;

  dockerComparison(
    request: DockerComparisonRequest
  ): Promise<CommandResult<DockerComparisonPage>>;
  dockerContainerAction(
    engineId: string,
    containerId: string,
    action: DockerContainerAction
  ): Promise<CommandResult<DockerStorageOperation>>;
  dockerStorageScan(force: boolean): Promise<CommandResult<DockerStorageView>>;
  dockerStoragePrepare(
    selections: DockerStorageSelection[]
  ): Promise<CommandResult<DockerStorageReview>>;
  dockerStorageExecute(
    token: string,
    confirmVolumes: boolean
  ): Promise<CommandResult<DockerStorageOperation>>;
  dockerStorageOperation(
    operationId: string
  ): Promise<CommandResult<DockerStorageOperation>>;
  dockerRetained(
    request: DockerRetainedRequest
  ): Promise<CommandResult<DockerRetainedPage>>;
  dockerDiscover(): Promise<CommandResult<DockerEngine[]>>;
  dockerConfigure(
    settings: DockerSettings
  ): Promise<CommandResult<DockerSnapshot>>;
  dockerSnapshot(): Promise<CommandResult<DockerSnapshot>>;
  dockerSubscribe(
    onSnapshot: (snapshot: DockerSnapshot) => void
  ): Promise<{ info: CommandResult<number>; unsubscribe: Unsubscribe }>;
  dockerDetail(
    engineId: string,
    containerId: string
  ): Promise<CommandResult<DockerContainer>>;
  dockerHistory(
    request: DockerHistoryRequest
  ): Promise<CommandResult<DockerHistoryPage>>;
  dockerEvents(
    request: DockerEventsRequest
  ): Promise<CommandResult<DockerEventsPage>>;
  dockerLogs(
    request: DockerLogsRequest,
    onBatch: (batch: DockerLogBatch) => void
  ): Promise<{ info: CommandResult<number>; unsubscribe: Unsubscribe }>;
  dockerResume(): Promise<CommandResult<DockerSnapshot>>;
  /** Opens an installed Docker runtime app and starts the engine's fast-retry window. */
  dockerLaunchRuntime(
    kind: DockerRuntimeKind
  ): Promise<CommandResult<DockerSnapshot>>;
  listHosts(): Promise<HostRecord[]>;
  listRemoteHosts(): Promise<RemoteHostRecord[]>;
  localRrJob(): Promise<RrJob | null>;
  hostVitals(host: HostId): Promise<CommandResult<HostVitals>>;
  setHostsRecentInterest(on: boolean): Promise<CommandResult<null>>;
  onRemoteHostsChanged(cb: (event: RemoteHostsChanged) => void): Unsubscribe;
  getRemoteUpdateStatus(id: string): Promise<CommandResult<RemoteUpdateStatus>>;
  setRemoteUpdatePolicy(
    id: string,
    checkUpdates: boolean,
    autoInstallUpdates: boolean
  ): Promise<CommandResult<RemoteUpdateStatus>>;
  remoteSshConfigStatus(): Promise<CommandResult<RemoteSshConfigStatus>>;
  inspectRemoteSshHost(
    alias: string
  ): Promise<CommandResult<RemoteSshHostTrust>>;
  acceptRemoteSshHost(token: string): Promise<CommandResult<null>>;
  prepareRemoteHost(
    lan: string | null,
    tailscale: string | null
  ): Promise<CommandResult<RemoteHostPreparation>>;
  addRemoteHost(
    config: RemoteHostConfig,
    install: boolean,
    showMenuBar: boolean,
    setupId: string
  ): Promise<CommandResult<RemoteHostRecord>>;
  cancelRemoteSetup(setupId: string): Promise<CommandResult<null>>;
  updateRemoteHost(
    config: RemoteHostConfig
  ): Promise<CommandResult<RemoteHostRecord>>;
  removeRemoteHost(
    id: string,
    deleteMirror: boolean,
    stopSharing: boolean,
    uninstallAgent: boolean,
    purgeAgent: boolean
  ): Promise<CommandResult<string | null>>;
  retryRemoteHost(id: string): Promise<CommandResult<null>>;
  resetRemoteHostIdentity(
    lan: string | null,
    tailscale: string | null
  ): Promise<CommandResult<RemoteHostPreparation>>;
  updateRemoteAgent(id: string): Promise<CommandResult<null>>;
  /** Restart a saved Linux host's agent service; it keeps its identity and history. */
  restartRemoteAgent(id: string): Promise<CommandResult<null>>;
  remoteAlertRules(host: HostId): Promise<CommandResult<RemoteAlertRules>>;
  setRemoteAlertRules(
    host: HostId,
    baseRevision: RulesRevision,
    rules: AlertRule[],
    keep: string[]
  ): Promise<CommandResult<RemoteAlertRules>>;
  /** The dashboard host-update notice last dismissed, `{variant}:{version}` (D-123). */
  hostUpdateNoticeDismissed(): Promise<CommandResult<string | null>>;
  dismissHostUpdateNotice(key: string): Promise<CommandResult<null>>;
  repairRemoteHost(id: string): Promise<CommandResult<RemoteHostRecord>>;
  getHost(host: HostId): Promise<CommandResult<HostRecord>>;
  getCapabilities(host: HostId): Promise<CommandResult<Capabilities>>;
  /**
   * Start this window's live stream, replacing an earlier one. Messages
   * arrive in the D-066 order: Caps, Status, Layouts, the last two minutes
   * as Backfill, then frames; older history follows as `backfill_earlier`
   * chunks, newest first, after the first frame.
   */
  subscribeLive(
    host: HostId,
    onMsg: (msg: LiveMsg) => void,
    options?: LiveOptions
  ): Promise<LiveSubscription>;
  /**
   * Which process rows this window wants (`view`, `null` with `interested`
   * false). Replaces the window's previous view, so a window with several
   * consumers sends their union (`ProcessInterest`). `stream` is
   * `SubscriptionInfo.stream`: the interest ends with that subscription.
   */
  setProcessInterest(
    host: HostId,
    interested: boolean,
    view: ProcessView | null,
    stream: number | null
  ): Promise<CommandResult<null>>;
  queryDiskIo(request: DiskIoRequest): Promise<CommandResult<DiskIoPage>>;
  listDiskIoDevices(host: HostId): Promise<CommandResult<DiskIoDevices>>;
  queryHistory(request: HistoryRequest): Promise<CommandResult<HistoryPage>>;
  queryProcessesAt(
    host: HostId,
    tMs: Millis
  ): Promise<CommandResult<ProcessesAt | null>>;
  /**
   * Which apps moved the interface's bytes over `[fromMs, toMs)` (D-089),
   * widened to whole buckets (draw the returned `from_ms`/`to_ms`). Per
   * direction, unless `clamped`, `apps + other_apps + overhead + system`
   * equals the interface total. `remote_host` for a host other than this Mac.
   */
  queryNetworkByApp(
    host: HostId,
    fromMs: Millis,
    toMs: Millis
  ): Promise<CommandResult<NetworkByApp>>;
  /**
   * Which apps used CPU, GPU, memory, disk and energy over `[fromMs, toMs)`
   * (D-099), widened to whole 10 s buckets, from the last hour of process
   * samples Rust keeps in memory: the largest `limit` by `by`, with what the
   * host measured beyond them in `other`. `remote_host` for a host other than
   * this Mac.
   */
  queryHistoricalUsage(
    request: HistoricalUsageRequest
  ): Promise<CommandResult<HistoricalUsageReply>>;
  queryUsageProcesses(
    request: UsageProcessRequest
  ): Promise<CommandResult<UsageProcessReply>>;
  queryUsageByApp(
    host: HostId,
    fromMs: Millis,
    toMs: Millis,
    by: UsageKey,
    limit: number
  ): Promise<CommandResult<UsageByApp>>;
  /**
   * The apps `queryUsageByApp` ranks first over `[fromMs, toMs)`, the largest
   * `limit` by `by`, each as one value per 10 s bucket from the same hour of
   * process samples: `null` where nothing was measured. `remote_host` for a
   * host other than this Mac; `invalid_argument` past the hour kept.
   */
  queryUsageSeries(
    host: HostId,
    fromMs: Millis,
    toMs: Millis,
    by: UsageKey,
    limit: number
  ): Promise<CommandResult<UsageSeries>>;
  /**
   * Unlabelled metrics over `[fromMs, toMs)`, widened to whole buckets and cut
   * at now: each one's average, largest sample and integral over the time
   * measured.
   */
  querySeriesStats(
    host: HostId,
    metrics: string[],
    fromMs: Millis,
    toMs: Millis
  ): Promise<CommandResult<SeriesStats>>;
  /**
   * When the host last woke: the end of its latest closed sleep gap in the
   * week before now, null when it did not sleep. Needs stored history.
   */
  lastWake(host: HostId): Promise<CommandResult<Millis | null>>;
  /** The monitored host's local and public addresses. */
  getHostAddresses(host: HostId): Promise<CommandResult<HostAddressesInfo>>;
  /**
   * Hourly averages (`cpu.total` or `thermal.hottest`) per local day. Build
   * `days` with `heatmapDays` (heatmap-days.ts): Rust takes each day's
   * local-hour boundaries in UTC and knows no time zone. `null` hours had
   * no samples, never 0.
   */
  queryHeatmap(request: HeatmapRequest): Promise<CommandResult<HeatmapDay[]>>;
  /**
   * Detector and alert events (v1.2) with `fromMs <= ts_ms < toMs`, oldest
   * first. A live view adds new ones from `onEventRecorded` instead of
   * refetching.
   */
  queryEvents(
    host: HostId,
    fromMs: Millis,
    toMs: Millis
  ): Promise<CommandResult<Event[]>>;
  /**
   * Rust opens a save dialog, then streams the range to the chosen file as
   * CSV. Resolves `{ kind: "cancelled" }` when the dialog is dismissed;
   * `export` errors mean the file could not be written.
   */
  exportCsv(request: ExportRequest): Promise<CommandResult<ExportOutcome>>;

  getSettings(): Promise<SettingsSnapshot>;
  updateSettings(
    patch: SettingsPatch
  ): Promise<CommandResult<SettingsSnapshot>>;
  historySize(host: HostId): Promise<CommandResult<ByteCount>>;
  historyGrowth(host: HostId): Promise<CommandResult<HistoryGrowth | null>>;
  clearHistory(host: HostId): Promise<CommandResult<ByteCount>>;
  /** Low-disk pause and size-limit trim (D-057, D-059); shared by every host. */
  historyHealth(host: HostId): Promise<CommandResult<HistoryHealth>>;
  /**
   * Move the history file aside (kept as `history-reset-<ms>.sqlite`) and
   * start an empty one (D-064). `store_busy` while another StatGlass process
   * holds it. Returns the new size on disk.
   */
  resetHistory(): Promise<CommandResult<ByteCount>>;
  setPaused(paused: boolean): Promise<void>;
  /** Intrinsic popover shell height, in logical points. */
  reportPopoverContentHeight(height: number): Promise<void>;
  openDashboard(route: string | null): Promise<CommandResult<null>>;
  sensorDump(host: HostId): Promise<CommandResult<SensorDump>>;
  /**
   * Quit or Force Quit one process (D-029). `startTimeUs` is the start time
   * the row showed; Rust answers `pid_reused` when the PID now belongs to a
   * different process.
   */
  processSignal(
    host: HostId,
    pid: number,
    startTimeUs: number,
    kind: SignalKind
  ): Promise<ProcessSignalResult>;
  /** What this build can do (D-065); fixed for the app run. */
  readListeners(
    host: HostId,
    port: number | null
  ): Promise<CommandResult<ListenerSnapshot>>;
  releaseListeners(
    host: HostId,
    snapshot: number
  ): Promise<CommandResult<null>>;
  listenerAction(
    host: HostId,
    snapshot: number,
    row: number,
    action: ListenerAction
  ): Promise<CommandResult<string>>;
  getEdition(): Promise<Edition>;
  /** The `~/.local/bin/statglass` link and whether it points at this app's CLI. */
  cliLinkStatus(): Promise<CommandResult<CliLinkStatus>>;
  /**
   * Creates or re-points the link, replacing a `stale` or `foreign` symlink
   * (Settings confirms a `foreign` one first). Anything else at the name, or a
   * link directory that isn't private, is left alone and reported as `blocked`.
   */
  cliInstallLink(): Promise<CommandResult<CliLinkStatus>>;

  /**
   * Volumes a host can scan for a space report. A remote host answers over
   * its session (D-117): `remote_incompatible` when it is too old to,
   * `remote_unreachable` when it is not connected.
   */
  diskSpaceVolumes(host: HostId): Promise<CommandResult<SpaceVolume[]>>;
  /**
   * Starts scanning a volume; `include` lists protected locations (by key)
   * the user chose to enter. Fails while another scan runs on that host.
   */
  diskSpaceStart(
    host: HostId,
    volume: string,
    include: string[]
  ): Promise<CommandResult<SpaceScanStatus>>;
  /**
   * Scans a Linux host's volume as root through the login's passwordless sudo
   * (D-170). Resolves once the host has connected and started, so it can take
   * a few seconds; a refusal says what sudo answered.
   */
  diskSpaceStartSudo(
    host: HostId,
    volume: string
  ): Promise<CommandResult<SpaceScanStatus>>;
  /** Progress of the host's running scan, or how the last one ended. */
  diskSpaceStatus(host: HostId): Promise<CommandResult<SpaceScanStatus>>;
  diskSpaceCancel(host: HostId): Promise<CommandResult<null>>;
  /** The host's finished report, kept while the dashboard window exists. */
  diskSpaceReport(host: HostId): Promise<CommandResult<SpaceReport | null>>;
  /** A folder's breakdown (`node: null` is the volume root), during or after a scan. */
  diskSpaceSubtree(
    host: HostId,
    report: number,
    node: number | null
  ): Promise<CommandResult<SpaceSubtree>>;
  diskSpaceLargestFiles(
    host: HostId,
    report: number
  ): Promise<CommandResult<SpaceFile[]>>;
  /** Shows an entry of this Mac's report in Finder (local only). */
  diskSpaceReveal(
    report: number,
    target: SpaceTarget
  ): Promise<CommandResult<null>>;
  /** An entry's path as the host shows it ("/Users/…" on a Mac's boot volume). */
  diskSpacePath(
    host: HostId,
    report: number,
    target: SpaceTarget
  ): Promise<CommandResult<string>>;
  /**
   * The largest actionable folders of this Mac's last boot-volume scan, kept
   * between launches; null before the first scan and for a remote host.
   */
  diskSpaceHighlights(
    host: HostId
  ): Promise<CommandResult<SpaceHighlights | null>>;
  /** Shows a folder of the highlights in Finder (local only). */
  diskSpaceLocate(
    host: HostId,
    report: number,
    parts: string[],
    largest: number | null
  ): Promise<CommandResult<SpaceLocation>>;
  diskSpaceDeveloperFiles(
    host: HostId,
    report: number
  ): Promise<CommandResult<DeveloperFiles>>;
  diskSpaceRevealDeveloperFolder(
    host: HostId,
    report: number,
    handle: number
  ): Promise<CommandResult<null>>;
  diskSpaceForgetComparison(host: HostId): Promise<CommandResult<null>>;
  diskSpaceRevealHighlight(path: string): Promise<CommandResult<null>>;
  getUpdateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<CommandResult<UpdateStatus>>;
  installUpdate(version: string): Promise<CommandResult<null>>;
  onUpdateStatusChanged(cb: (status: UpdateStatus) => void): Unsubscribe;
  getWindowAppearance(): Promise<WindowAppearance>;
  /** Whether the dashboard should show the GitHub star prompt. */
  getStarPromptStatus(): Promise<StarPromptStatus>;
  /** Persist the user's star, dismiss, or snooze choice for the GitHub star prompt. */
  actOnStarPrompt(
    action: StarPromptAction
  ): Promise<CommandResult<StarPromptStatus>>;
  /** A star, dismiss or snooze was saved, from any window or the app menu. */
  onStarPromptChanged(cb: (status: StarPromptStatus) => void): Unsubscribe;
  /** Every alert destination with its last delivery, and a launch load error. */
  getAlertDestinations(): Promise<AlertDestinationsView>;
  /** Adds a destination or replaces the one with its id; `invalid_argument` with the reason. */
  saveAlertDestination(
    destination: Destination
  ): Promise<CommandResult<AlertDestinationsView>>;
  /** Removes a destination; `invalid_argument` for an unknown id. */
  deleteAlertDestination(
    id: string
  ): Promise<CommandResult<AlertDestinationsView>>;
  /** Sends a test message to a destination, saved or not, and answers its outcome. */
  testAlertDestination(
    destination: Destination
  ): Promise<CommandResult<DeliveryOutcome>>;
  /** A destination was saved or deleted, or a delivery to one finished. */
  onAlertDestinationsChanged(
    cb: (view: AlertDestinationsView) => void
  ): Unsubscribe;
  /** Opens a pairing offer for a phone and returns its QR (RFC 2.4). */
  pairingStart(): Promise<CommandResult<PairingOffer>>;
  /** Where the offer `nonce` stands: waiting, a phone pending approval, or final. */
  pairingStatus(nonce: string): Promise<CommandResult<PairingStatus>>;
  /** Approves the phone waiting on `nonce` and installs its device key. */
  pairingApprove(nonce: string): Promise<CommandResult<PairingStatus>>;
  /** Denies the phone waiting on `nonce`; no device key is installed. */
  pairingDeny(nonce: string): Promise<CommandResult<PairingStatus>>;
  /** Withdraws the offer `nonce` and removes its one-time pairing key. */
  pairingCancel(nonce: string): Promise<CommandResult<null>>;
  /** The phones paired with this Mac, with when each last connected. */
  pairedDevices(): Promise<CommandResult<PairedDeviceInfo[]>>;
  /** Removes the device `tag`'s key; false when no device has that tag. */
  revokeDevice(tag: string): Promise<CommandResult<boolean>>;
  handoverBundleStart(): Promise<CommandResult<HandoverOffer>>;
  deviceIntents(): Promise<CommandResult<DeviceIntentInfo[]>>;
  retryDeviceIntents(): Promise<CommandResult<null>>;
  /** Open an http(s) URL in the default browser (sensor dump GitHub issue). */
  openUrl(url: string): Promise<void>;
  /** Close this window (onboarding Skip and Done). */
  closeWindow(): Promise<void>;

  /**
   * The dashboard window only: Rust asks an open dashboard to show a route
   * (`open_dashboard` with a route while the window exists).
   */
  onNavigateRequested(cb: (event: NavigateRequested) => void): Unsubscribe;
  onSettingsChanged(cb: (event: SettingsChanged) => void): Unsubscribe;
  onCapabilitiesChanged(cb: (event: CapabilitiesChanged) => void): Unsubscribe;
  /** Every host record, local first, when one changes (`chip_known`). */
  onHostsChanged(cb: (event: HostsChanged) => void): Unsubscribe;
  onHistoryHealthChanged(
    cb: (event: HistoryHealthChanged) => void
  ): Unsubscribe;
  /**
   * A detector or alert fired on a host. Sent once the event is queued with
   * a commit request, not once committed: a `queryEvents` started right
   * after may still miss it (D-083).
   */
  onEventRecorded(cb: (event: EventRecorded) => void): Unsubscribe;
  onWindowAppearanceChanged(
    cb: (event: WindowAppearanceChanged) => void
  ): Unsubscribe;
  /** Native visibility, including occlusion, rather than WKWebView document visibility. */
  onWindowVisibility(cb: (visible: boolean) => void): Unsubscribe;
  /**
   * Whether the window can be seen now. Read after the newest
   * `onWindowVisibility` listener is in place, so no change is lost between
   * the two; rejects when that listener could not be registered.
   */
  windowVisible(): Promise<boolean>;
}
