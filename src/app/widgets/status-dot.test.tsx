import { render } from "@testing-library/react";
import { expectJsonRoundTrip } from "@tests/widget-json";
import { StatusDot } from "./status-dot";

describe("StatusDot", () => {
  it.each(["live", "idle", "paused", "stale"] as const)(
    "renders a decorative %s mark",
    (state) => {
      const { container } = render(
        <StatusDot state={state} className="shrink-0" />
      );
      const mark = container.firstElementChild;
      expect(mark).toHaveAttribute("aria-hidden", "true");
      expect(mark).not.toHaveAttribute("tabindex");
      expectJsonRoundTrip(StatusDot, { state, className: "shrink-0" });
    }
  );
});
