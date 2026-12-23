import { render } from "@testing-library/react";
import { expectJsonRoundTrip } from "@tests/widget-json";
import { StatusDot } from "./status-dot";

describe("StatusDot", () => {
  const STATES = ["live", "idle", "paused", "stale"] as const;

  it("draws a different mark for every state", () => {
    const marks = STATES.map(
      (state) => render(<StatusDot state={state} />).container.innerHTML
    );
    expect(new Set(marks).size).toBe(STATES.length);
  });

  it.each(STATES)("renders a decorative %s mark", (state) => {
    const { container } = render(
      <StatusDot state={state} className="shrink-0" />
    );
    const mark = container.firstElementChild;
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).not.toHaveAttribute("tabindex");
    expectJsonRoundTrip(StatusDot, { state, className: "shrink-0" });
  });
});
