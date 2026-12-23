import { jest } from "@jest/globals";
import { Profiler, type ProfilerOnRenderCallback } from "react";
import type { ReorderableListProps } from "react-native-reorderable-list";

const list = jest.requireActual<typeof import("react-native-reorderable-list")>(
  "react-native-reorderable-list"
);

const ReorderableList = jest.fn((props: ReorderableListProps<unknown>) => (
  <list.default {...props} />
));
const NestedReorderableList = jest.fn(
  (props: ReorderableListProps<unknown>) => (
    <list.NestedReorderableList {...props} />
  )
);

export const reorderableListMock = {
  ...list,
  __esModule: true,
  default: ReorderableList,
  NestedReorderableList,
};

/** Deliver the callbacks that iOS worklets send to the real list. */
export function dragCallbacks(nested = false) {
  return (nested ? NestedReorderableList : ReorderableList).mock.lastCall?.[0];
}

export function profileNestedRows(onRender: ProfilerOnRenderCallback) {
  NestedReorderableList.mockImplementation((props) => (
    <list.NestedReorderableList
      {...props}
      renderItem={(info) => (
        <Profiler
          id={props.keyExtractor?.(info.item, info.index) ?? String(info.index)}
          onRender={onRender}
        >
          {props.renderItem?.(info)}
        </Profiler>
      )}
    />
  ));
}
