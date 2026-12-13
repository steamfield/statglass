import type { Accent } from "@core/widget-models/tokens";
import { CardGlow } from "@/cards/module-card";
import { Card, type CardProps } from "@/ui/card";

/** Keep the host card's accent when opening its chart. */
export function ChartCard({
  accent,
  children,
  ...props
}: CardProps & { accent: Accent }) {
  return (
    <Card {...props}>
      <CardGlow accent={accent} />
      {children}
    </Card>
  );
}
