import { fireEvent, screen, type within } from "@testing-library/react-native";

type Node = Parameters<typeof within>[0];

export function nativeHeaders(root: Node | null | undefined = screen.root) {
  return root?.queryAll((node) => node.type === "RNSScreenStackHeaderConfig");
}

export function headerRightItem(root: Node) {
  return root.queryAll(
    ({ type, props }) =>
      type === "RNSScreenStackHeaderSubview" &&
      props.type === "right" &&
      props.hidesSharedBackground === true
  )[0];
}

export function refreshControl() {
  return screen.container.queryAll(
    (node) => node.type === "RCTRefreshControl"
  )[0];
}

export function pullToRefresh() {
  const control = refreshControl();
  if (!control) throw new Error("Expected the iOS pull-to-refresh control");
  return fireEvent(control, "refresh");
}

export function showRows(
  keys: string[],
  list = screen.getByLabelText("Hosts list")
) {
  return fireEvent(list, "viewableItemsChanged", {
    viewableItems: keys.map((key) => ({ key })),
  });
}
