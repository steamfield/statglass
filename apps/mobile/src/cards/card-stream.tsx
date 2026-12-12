/** Area plot geometry shared by the CPU and GPU cards. */
import type { StreamAreaData } from "@core/widget-models/stream-area";
import { StreamArea } from "@/widgets/stream-area";

/** Expanded plots match the height of an Overview area chart. */
export const AREA_HEIGHT = 88;

/** CPU and GPU keep a short plot when their details collapse. */
export function CardStream({
  stream,
  compact,
}: {
  stream: StreamAreaData | null;
  compact: boolean;
}) {
  if (!stream) return null;
  if (!compact) return <StreamArea {...stream} height={AREA_HEIGHT} />;
  const { ceilingLabel: _ceiling, windowLabel: _window, ...plot } = stream;
  return <StreamArea {...plot} variant="spark" height={14} />;
}
