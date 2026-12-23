import { render, screen } from "@testing-library/react";
import { MeterCell } from "./data-table-cells";

describe("MeterCell", () => {
  it("shows the percent beside a decorative meter track", () => {
    const { container } = render(
      <MeterCell fraction={0.25} fill="var(--color-cpu)">
        25.0%
      </MeterCell>
    );
    const track = container.firstElementChild?.firstElementChild;
    expect(track).toHaveAttribute("aria-hidden", "true");
    expect(track).not.toHaveAttribute("data-missing");
    expect(screen.getByText("25.0%")).toBeVisible();
  });

  it("shows a used / limit pair", () => {
    render(
      <MeterCell fraction={0.5} fill="var(--color-mem)" figure="ratio">
        1 GB / 2 GB
      </MeterCell>
    );
    expect(screen.getByText("1 GB / 2 GB")).toBeVisible();
  });

  it("leaves the track empty for a missing reading, never a zero fill", () => {
    const { container } = render(
      <MeterCell fraction={null} fill="var(--color-cpu)">
        —
      </MeterCell>
    );
    const track = container.firstElementChild?.children[0];
    expect(track).toHaveAttribute("data-missing", "true");
    expect(track?.children).toHaveLength(0);
  });
});
