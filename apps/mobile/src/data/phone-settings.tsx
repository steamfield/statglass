/**
 * The phone's own settings: host order, names and removals, card density
 * and order, the chart window, appearance, cellular use and the app lock.
 */
import type {
  HostId,
  MemoryUnit,
  NetworkUnit,
  SharedUnits,
} from "@core/generated/types";
import type { PopoverCard } from "@core/popover/card-order";
import { settingsErrorText } from "@core/settings-patch";
import { File, Paths } from "expo-file-system";
import { writeAsStringAsync } from "expo-file-system/legacy";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Alert, Appearance } from "react-native";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { DEFAULT_CHART_WINDOW_MS, isPhoneRange } from "./chart-window";

/** Everything the phone remembers about how to show hosts. */
export interface PhoneSettings {
  /** Hosts in the user's order; hosts not listed follow in list order. */
  hostOrder: HostId[];
  /** Names given on the phone; they win over the host's own name. */
  hostNames: Record<HostId, string>;
  /** Hosts removed from the phone's list. */
  removed: HostId[];
  /** Cards shown in compact density (header and headline only). */
  compact: Record<PopoverCard, boolean>;
  /** The user's card order; null keeps the popover's module order. */
  cardOrder: PopoverCard[] | null;
  /** The rolling window, in milliseconds, every chart follows until changed. */
  chartWindowMs: number;
  hiddenCards: PopoverCard[];
  openLastHost: boolean;
  lastHost: HostId | null;
  dismissedSwitchHint: boolean;
  dismissedCardHint: boolean;
  dismissedHostHint: boolean;
  dismissedChartHint: boolean;
  demoHostOrder: HostId[];
  /** Memory and network units shared by a paired Mac; null uses defaults. */
  units: SharedUnits | null;
  appearance: "system" | "light" | "dark";
  liveOnCellular: boolean;
  appLock: boolean;
}

/** What a fresh install starts with. */
export const DEFAULT_PHONE_SETTINGS: PhoneSettings = {
  hostOrder: [],
  hostNames: {},
  removed: [],
  compact: {
    cpu: false,
    memory: false,
    gpu: false,
    power: true,
    network: false,
    battery: false,
  },
  cardOrder: null,
  hiddenCards: [],
  openLastHost: false,
  lastHost: null,
  dismissedSwitchHint: false,
  dismissedCardHint: false,
  dismissedHostHint: false,
  dismissedChartHint: false,
  demoHostOrder: [],
  chartWindowMs: DEFAULT_CHART_WINDOW_MS,
  units: null,
  appearance: "system",
  liveOnCellular: true,
  appLock: false,
};

/** Forget phone-local references only after a native removal succeeds. */
export function forgetHost(id: HostId) {
  return (settings: PhoneSettings) => {
    const hostNames = { ...settings.hostNames };
    delete hostNames[id];
    return {
      hostNames,
      hostOrder: settings.hostOrder.filter((host) => host !== id),
      lastHost: settings.lastHost === id ? null : settings.lastHost,
    };
  };
}

/** Writes to the settings. */
export interface PhoneSettingsActions {
  set(
    patch:
      | Partial<PhoneSettings>
      | ((settings: PhoneSettings) => Partial<PhoneSettings>)
  ): void;
}

type PhoneSettingsStore = StoreApi<PhoneSettings>;

/** A new settings store starting from the defaults plus `initial`. */
export function createPhoneSettingsStore(
  initial: Partial<PhoneSettings> = {}
): PhoneSettingsStore {
  return createStore<PhoneSettings>()(() => ({
    ...DEFAULT_PHONE_SETTINGS,
    ...initial,
  }));
}

const StoreContext = createContext<PhoneSettingsStore | null>(null);

/** Reads and replaces the phone's entire settings document. */
export interface PhoneSettingsStorage {
  read(): string | null | Promise<string | null>;
  write(text: string): void | Promise<void>;
}

const DOCUMENT_STORAGE: PhoneSettingsStorage = {
  read() {
    const file = new File(Paths.document, "phone-settings.json");
    return file.exists ? file.text() : null;
  },
  write(text) {
    // The Expo iOS string writer in the legacy API atomically replaces the file.
    return writeAsStringAsync(
      new File(Paths.document, "phone-settings.json").uri,
      text
    );
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

const MEMORY_UNITS = new Set<string>(["decimal", "binary"]);
const NETWORK_UNITS = new Set<string>(["bytes_per_sec", "bits_per_sec"]);

function isMemoryUnit(value: unknown): value is MemoryUnit {
  return typeof value === "string" && MEMORY_UNITS.has(value);
}

function isNetworkUnit(value: unknown): value is NetworkUnit {
  return typeof value === "string" && NETWORK_UNITS.has(value);
}

function parseStoredUnits(value: unknown): SharedUnits | null {
  if (!isRecord(value)) return null;
  if (!isMemoryUnit(value.memory) || !isNetworkUnit(value.network)) {
    return null;
  }
  return { memory: value.memory, network: value.network };
}

const cards = Object.keys(DEFAULT_PHONE_SETTINGS.compact) as PopoverCard[];

function knownCards(value: unknown): PopoverCard[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (id): id is PopoverCard =>
          typeof id === "string" &&
          Object.hasOwn(DEFAULT_PHONE_SETTINGS.compact, id)
      )
    ),
  ];
}

function readSettings(text: string): PhoneSettings {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("Expected a settings object");
  const settings = {
    ...DEFAULT_PHONE_SETTINGS,
    ...parsed,
    hiddenCards: knownCards(parsed.hiddenCards),
    cardOrder: Array.isArray(parsed.cardOrder)
      ? [...new Set([...knownCards(parsed.cardOrder), ...cards])]
      : null,
    openLastHost: parsed.openLastHost === true,
    lastHost:
      typeof parsed.lastHost === "string" && parsed.lastHost.trim()
        ? parsed.lastHost
        : null,
    dismissedSwitchHint: parsed.dismissedSwitchHint === true,
    dismissedCardHint: parsed.dismissedCardHint === true,
    dismissedHostHint: parsed.dismissedHostHint === true,
    dismissedChartHint: parsed.dismissedChartHint === true,
    demoHostOrder: isStringArray(parsed.demoHostOrder)
      ? parsed.demoHostOrder
      : [],
    // Units decode leniently so a newer or corrupt value never resets other settings.
    units: parseStoredUnits(parsed.units),
  };
  if (
    !isStringArray(settings.hostOrder) ||
    !isStringArray(settings.removed) ||
    !isRecord(settings.hostNames) ||
    !Object.values(settings.hostNames).every(
      (name) => typeof name === "string"
    ) ||
    !isRecord(settings.compact) ||
    !Object.keys(DEFAULT_PHONE_SETTINGS.compact).every(
      (card) => typeof settings.compact[card as PopoverCard] === "boolean"
    ) ||
    !isPhoneRange(settings.chartWindowMs) ||
    !["system", "light", "dark"].includes(settings.appearance) ||
    typeof settings.liveOnCellular !== "boolean" ||
    typeof settings.appLock !== "boolean"
  ) {
    throw new Error("Invalid phone settings");
  }
  return settings;
}

const SAVE_DELAY_MS = 500;

function reportSaveFailure(error: unknown) {
  Alert.alert(
    settingsErrorText({
      kind: "settings_not_saved",
      message: error instanceof Error ? error.message : String(error),
    })
  );
}

function persistChanges(
  store: PhoneSettingsStore,
  storage: PhoneSettingsStorage
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  let saved = store.getState();
  let failures = 0;

  async function save(snapshot: PhoneSettings, priorFailures: number) {
    // Queued snapshots include the edits a failed write rolled back.
    if (priorFailures !== failures) return;
    try {
      await storage.write(JSON.stringify(snapshot));
      saved = snapshot;
    } catch (error) {
      failures++;
      clearTimeout(timer);
      timer = undefined;
      store.setState(saved, true);
      if (failures === 1) {
        console.warn("[phone settings] Could not save settings", error);
      }
      reportSaveFailure(error);
    }
  }

  function flush() {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    const snapshot = store.getState();
    const priorFailures = failures;
    pending = pending.then(() => save(snapshot, priorFailures));
  }

  const stop = store.subscribe((settings) => {
    if (settings === saved) return;
    clearTimeout(timer);
    timer = setTimeout(flush, SAVE_DELAY_MS);
  });
  return () => {
    stop();
    flush();
  };
}

function AppearanceBridge(): null {
  const appearance = usePhoneSettings((settings) => settings.appearance);
  useEffect(() => {
    Appearance.setColorScheme(appearance === "system" ? "auto" : appearance);
  }, [appearance]);
  return null;
}

/** Props for {@link PhoneSettingsProvider}. */
export interface PhoneSettingsProviderProps {
  children: ReactNode;
  /** Settings to start from instead of the defaults, as tests use. */
  initial?: Partial<PhoneSettings>;
  /** Storage for this mount. Tests may supply an in-memory adapter. */
  storage?: PhoneSettingsStorage;
}

/** Owns one settings store for everything below it. */
export function PhoneSettingsProvider({
  children,
  initial,
  // Tests opt into persistence by supplying their own adapter.
  storage = initial === undefined && process.env.NODE_ENV !== "test"
    ? DOCUMENT_STORAGE
    : undefined,
}: PhoneSettingsProviderProps) {
  const [store] = useState(() => createPhoneSettingsStore(initial));
  const [ready, setReady] = useState(storage === undefined);
  const read = useRef<Promise<PhoneSettings | null> | null>(null);

  useEffect(() => {
    if (!storage) return;
    let active = true;
    let stop: (() => void) | undefined;
    read.current ??= Promise.resolve()
      .then(() => storage.read())
      .then((text) => (text === null ? null : readSettings(text)))
      .catch((error: unknown) => {
        console.warn("[phone settings] Could not read settings", error);
        return null;
      });
    void read.current.then((settings) => {
      if (!active) return;
      if (settings) store.setState(settings);
      stop = persistChanges(store, storage);
      setReady(true);
    });
    return () => {
      active = false;
      stop?.();
    };
  }, [storage, store]);

  if (!ready) return null;
  return (
    <StoreContext.Provider value={store}>
      <AppearanceBridge />
      {children}
    </StoreContext.Provider>
  );
}

function useSettingsStore(hook: string): PhoneSettingsStore {
  const store = useContext(StoreContext);
  if (store === null) {
    throw new Error(
      `${hook} was called outside PhoneSettingsProvider; mount it in the root layout (Providers) or the test's render helper.`
    );
  }
  return store;
}

/**
 * A slice of the settings; re-renders when the slice changes. Return a
 * stable value (a field, not a fresh object) or the caller re-renders on
 * every write.
 * @throws {Error} outside the provider
 */
export function usePhoneSettings<T>(select: (s: PhoneSettings) => T): T {
  return useStore(useSettingsStore("usePhoneSettings"), select);
}

/**
 * The settings writes.
 * @throws {Error} outside the provider
 */
export function usePhoneSettingsActions(): PhoneSettingsActions {
  const store = useSettingsStore("usePhoneSettingsActions");
  return useMemo<PhoneSettingsActions>(
    () => ({ set: (patch) => store.setState(patch) }),
    [store]
  );
}
