/** Native horizontal paging within the dashboard’s vertical scroll view. */
import type { HostId, HostRecord } from "@core/generated/types";
import { useIsFocused } from "expo-router";
import { type ComponentRef, useLayoutEffect, useRef, useState } from "react";
import {
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useHostLiveSubscription } from "@/data/live";
import {
  usePhoneSettings,
  usePhoneSettingsActions,
} from "@/data/phone-settings";
import { useUnlocked } from "@/lock/unlocked";
import { ScreenScroll } from "@/ui/screen-scroll";
import { DashboardControls } from "./dashboard-controls";
import { HostPage } from "./host-page";
import { PagePosition } from "./machine-menu";

/** Preserve offsets by identity and only settle swipes against the original roster. */
export function HostPager({
  host,
  hosts,
  index,
  editing,
  setEditing,
  choose,
  dragging,
  setDragging,
}: {
  editing: boolean;
  setEditing(value: boolean): void;
  choose(id: string): void;
  dragging: boolean;
  setDragging(value: boolean): void;
  host: HostId;
  hosts: HostRecord[];
  index: number;
}) {
  const { set } = usePhoneSettingsActions();
  const hint =
    !usePhoneSettings((s) => s.dismissedSwitchHint) && hosts.length > 1;
  const unlocked = useUnlocked();
  const swipe = useRef<{ width: number; ids: string[] } | null>(null);
  const dimensions = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  const width = dimensions.width - left - right;
  const focused = useIsFocused() && unlocked;
  const list = useRef<FlatList<HostRecord>>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const offsets = useRef(new Map<HostId, number>());
  function rememberOffset(event: NativeSyntheticEvent<NativeScrollEvent>) {
    if (!focused || event.target !== event.currentTarget) return;
    offsets.current.set(host, event.nativeEvent.contentOffset.y);
  }
  const previousHost = useRef(host);
  const position = useRef({ index, width });
  const [heights, setHeights] = useState<Record<HostId, number>>({});
  const height = heights[host];
  useHostLiveSubscription(host);
  useLayoutEffect(() => {
    if (!focused || dragging) swipe.current = null;
    if (position.current.index !== index || position.current.width !== width) {
      list.current?.scrollToOffset({ offset: index * width, animated: false });
      position.current = { index, width };
    }
    if (previousHost.current !== host) {
      previousHost.current = host;
      // A negative offset is clamped to the top of UIKit's automatic inset.
      scroll.current?.scrollTo({
        y: offsets.current.get(host) ?? -dimensions.height,
        animated: false,
      });
    }
  }, [dimensions.height, host, index, width, focused, dragging]);

  return (
    // UIKit attaches the collapsible title to the first scroll view.
    <ScreenScroll
      ref={scroll}
      reorderable
      onScrollToTop={rememberOffset}
      onScrollEndDrag={rememberOffset}
      onMomentumScrollEnd={rememberOffset}
      directionalLockEnabled
      contentContainerStyle={{ paddingLeft: left, paddingRight: right }}
    >
      <PagePosition
        index={index}
        count={hosts.length}
        hint={hint}
        dismiss={() => set({ dismissedSwitchHint: true })}
      />
      <FlatList
        scrollEnabled={!dragging}
        onScrollBeginDrag={() => {
          swipe.current = { width, ids: hosts.map((h) => h.id) };
        }}
        ref={list}
        data={hosts}
        extraData={host}
        style={height === undefined ? null : { height }}
        contentContainerStyle={{ alignItems: "flex-start" }}
        keyExtractor={(record) => record.id}
        renderItem={({ item }) => (
          <DashboardControls.Provider
            value={{
              active: focused && item.id === host,
              editing: editing && focused && item.id === host,
              setEditing,
              setDragging,
              showSwitchHint: hint,
            }}
          >
            <HostPage
              host={item}
              width={width}
              active={focused && item.id === host}
              onLayout={({ nativeEvent: { layout } }) => {
                setHeights((previous) =>
                  previous[item.id] === layout.height
                    ? previous
                    : { ...previous, [item.id]: layout.height }
                );
              }}
            />
          </DashboardControls.Provider>
        )}
        accessibilityLabel="Hosts pager"
        horizontal
        pagingEnabled
        directionalLockEnabled
        contentInsetAdjustmentBehavior="never"
        showsHorizontalScrollIndicator={false}
        initialNumToRender={3}
        windowSize={3}
        initialScrollIndex={index}
        getItemLayout={(_, i) => ({
          index: i,
          length: width,
          offset: width * i,
        })}
        onMomentumScrollEnd={({ nativeEvent }) => {
          const started = swipe.current;
          swipe.current = null;
          if (!started) return;
          const next = Math.round(nativeEvent.contentOffset.x / width);
          const page = hosts[next];
          if (
            !focused ||
            dragging ||
            !page ||
            started.width !== width ||
            started.ids.length !== hosts.length ||
            started.ids.some((id, i) => id !== hosts[i]?.id)
          ) {
            // UIKit has already moved even when the old selection kept its index.
            list.current?.scrollToOffset({
              offset: index * width,
              animated: false,
            });
            return;
          }
          position.current = { index: next, width };
          choose(page.id);
        }}
      />
    </ScreenScroll>
  );
}
