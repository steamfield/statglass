import { render, screen } from "@testing-library/react";
import { expectJsonRoundTrip } from "@tests/widget-json";
import { AlertChip } from "./alert-chip";

describe("AlertChip", () => {
  it.each(["warn", "critical"] as const)(
    "shows the %s text and decorative icon",
    (tone) => {
      render(<AlertChip tone={tone} text={`Pressure: ${tone}`} />);
      const chip = screen.getByText(`Pressure: ${tone}`);
      expect(chip).toBeVisible();
      expect(chip.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
      expectJsonRoundTrip(AlertChip, { tone, text: `Pressure: ${tone}` });
    }
  );

  it("marks a warning and a critical alert differently without the text", () => {
    const mark = (tone: "warn" | "critical") =>
      render(
        <AlertChip tone={tone} text="Pressure" iconOnly />
      ).container.querySelector("svg")?.innerHTML;
    expect(mark("warn")).not.toBe(mark("critical"));
  });
});

it("offers a small labeled chip", () => {
  render(<AlertChip tone="warn" text="Pressure: warn" size="small" />);
  expect(screen.getByText("Pressure: warn")).toBeVisible();
  expectJsonRoundTrip(AlertChip, {
    tone: "warn",
    text: "Pressure: warn",
    size: "small",
  });
});

it("offers a decorative icon-only variant", () => {
  const view = render(
    <AlertChip tone="critical" text="Connection failed" iconOnly />
  );
  expect(screen.queryByText("Connection failed")).not.toBeInTheDocument();
  expect(view.container.firstChild).toHaveAttribute("aria-hidden", "true");
  expect(view.container.querySelector("svg")).toHaveAttribute(
    "aria-hidden",
    "true"
  );
  expectJsonRoundTrip(AlertChip, {
    tone: "critical",
    text: "Connection failed",
    iconOnly: true,
  });
});
