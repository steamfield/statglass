import type { Transport } from "@core/transport";
import { useEffect, useState } from "react";
import { watchNativeVisibility } from "~/lib/native-visibility";

/** Whether the native window can be seen; false until it answers. */
export function useWindowVisibility(transport: Transport): boolean {
  const [windowVisible, setWindowVisible] = useState(false);
  useEffect(
    () => watchNativeVisibility(transport, setWindowVisible),
    [transport]
  );
  return windowVisible;
}
