import { render } from "@testing-library/react";
import { ChartLoading } from "./chart-loading";

it("renders one decorative loading track with a single scan segment", () => {
  const { container } = render(<ChartLoading />);
  const tracks = container.querySelectorAll("[data-chart-loading]");
  expect(tracks).toHaveLength(1);
  const track = tracks[0];
  expect(track).toHaveAttribute("aria-hidden", "true");
  expect(track).not.toHaveAttribute("role");
  expect(track?.children).toHaveLength(1);
  expect(track?.textContent).toBe("");
});
