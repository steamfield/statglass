/** Navigation header, entering sections, history-range note, and virtualized events for a module page. */
import type { Event } from "@core/generated/types";
import { Stack } from "expo-router";
import {
  Children,
  createContext,
  Fragment,
  isValidElement,
  type ReactNode,
  useCallback,
  useContext,
  useState,
} from "react";
import { View } from "react-native";
import type { SeriesSource } from "@/data/module-series";
import { Entrance, EntranceProvider } from "@/ui/entrance";
import { ScreenScroll } from "@/ui/screen-scroll";
import { Text } from "@/ui/text";
import { EventsList } from "./events-list";
import { ModuleNotice } from "./module-notice";
import { rangeHeaderOptions } from "./range-control";

/** Desktop-matching note shown when the module's main chart reads recorded history. */
export const HISTORY_RANGE_NOTE =
  "Charts and totals use recorded history. Current readings stay live. Hatched areas have missing data.";

/** Chart-derived state reported by `SeriesChart` up to its enclosing `ModuleFrame`. */
export interface ModuleFrameChartState {
  source: SeriesSource;
  showHistoryNote: boolean;
  eventsTruncated: boolean;
}

/** Reports a page's main chart state to `ModuleFrame` without changing page props. */
export const ModuleFrameChartReporter = createContext<
  ((state: ModuleFrameChartState | null) => void) | null
>(null);

/** Carries a failed status refresh to the frame while keeping its page mounted. */
export const ModuleStatusNotice = createContext<ReactNode>(null);

/**
 * The page's top-level sections, with fragments opened so each card of a
 * `connected ? <>…</> : …` branch enters on its own.
 */
function sections(
  children: ReactNode,
  prefix = ""
): { key: string; node: ReactNode }[] {
  return Children.toArray(children).flatMap((child, index) => {
    const key = `${prefix}${isValidElement(child) && child.key !== null ? child.key : index}`;
    if (
      isValidElement<{ children?: ReactNode }>(child) &&
      child.type === Fragment
    )
      return sections(child.props.children, `${key}/`);
    return [{ key, node: child }];
  });
}

/**
 * One entering section. Its own gap spaces a fragment a component returns,
 * and a section that renders nothing drops its spacing, as it would without
 * the wrapper: the page's sections are spaced by padding, not the parent's gap.
 */
function Section({ children }: { children: ReactNode }) {
  const [empty, setEmpty] = useState(false);
  return (
    <Entrance>
      <View className={empty ? "" : "pt-5"}>
        <View
          className="gap-5"
          onLayout={({ nativeEvent }) =>
            setEmpty(nativeEvent.layout.height === 0)
          }
        >
          {children}
        </View>
      </View>
    </Entrance>
  );
}

/** Renders the module's navigation bar and scrolling sections. */
export function ModuleFrame({
  title,
  subtitle,
  range,
  onRange,
  children,
  events,
  eventsTruncated,
  showDate,
}: {
  title: string;
  /** Text, or a component that reads its own live values so a tick re-renders only it. */
  subtitle: ReactNode;
  range: number;
  onRange(ms: number): void;
  children: ReactNode;
  /** Passing an events reply keeps its rows virtualized in the screen's scroll. */
  events?: readonly Event[] | undefined;
  /** Explicit override when a caller knows the events reply was clamped. */
  eventsTruncated?: boolean | undefined;
  showDate?: boolean;
}) {
  const statusNotice = useContext(ModuleStatusNotice);
  const [chartState, setChartState] = useState<ModuleFrameChartState | null>(
    null
  );
  const reportChartState = useCallback((next: ModuleFrameChartState | null) => {
    setChartState((previous) =>
      previous?.source === next?.source &&
      previous?.showHistoryNote === next?.showHistoryNote &&
      previous?.eventsTruncated === next?.eventsTruncated
        ? previous
        : next
    );
  }, []);
  const showHistoryNote =
    chartState?.source === "history" && chartState.showHistoryNote;
  const truncated = eventsTruncated ?? chartState?.eventsTruncated ?? false;
  // Each section of the page enters in reading order, as a desktop module page does.
  const body = (
    <EntranceProvider>
      <View>
        {subtitle && (
          // The range control fills the bar's trailing side, so the subtitle
          // sits under the bar, as it sits under the title on the Mac.
          <Entrance>
            <Text variant="caption" className="pt-4">
              {subtitle}
            </Text>
          </Entrance>
        )}
        {statusNotice && <Section>{statusNotice}</Section>}
        {showHistoryNote && (
          <Section>
            <ModuleNotice message={HISTORY_RANGE_NOTE} />
          </Section>
        )}
        {sections(children).map(({ key, node }) => (
          <Section key={key}>{node}</Section>
        ))}
      </View>
    </EntranceProvider>
  );
  return (
    <ModuleFrameChartReporter.Provider value={reportChartState}>
      <Stack.Screen
        options={{
          title,
          headerLargeTitle: false,
          ...rangeHeaderOptions(range, onRange),
        }}
      />
      {showDate === undefined ? (
        <ScreenScroll contentContainerClassName="px-4 pb-5">
          {body}
        </ScreenScroll>
      ) : (
        <EventsList events={events} showDate={showDate} truncated={truncated}>
          {body}
        </EventsList>
      )}
    </ModuleFrameChartReporter.Provider>
  );
}
