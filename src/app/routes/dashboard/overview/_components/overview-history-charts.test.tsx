import { screen } from "@testing-library/react";
import { nextFrame } from "@tests/live-frames";
import { renderWithProviders } from "@tests/test-utils";
import { act, useState } from "react";
import { CPU_HERO } from "~/components/module-hero";
import { type HostStore, useHostStore } from "~/stores/host-store";
import { OverviewHistoryChart } from "./overview-history-charts";

const FIVE_MINUTES = 300_000;

it("redraws an Overview chart for its own samples, not for its card", async () => {
  // A chart draw asks the spec for its lines once.
  const lines = vi.fn(CPU_HERO.lines);
  const spec = { ...CPU_HERO, lines };
  let store: HostStore | undefined;
  function Card() {
    store = useHostStore();
    const [value, setValue] = useState(0);
    return (
      <>
        <button type="button" onClick={() => setValue((v) => v + 1)}>
          value {value}
        </button>
        <OverviewHistoryChart
          spec={spec}
          windowMs={FIVE_MINUTES}
          accent="cpu"
        />
      </>
    );
  }
  const { transport, user } = renderWithProviders(<Card />);
  await screen.findByRole("img", { name: /last 5 minutes/ });
  await act(async () => transport.tick());

  lines.mockClear();
  await user.click(screen.getByRole("button", { name: "value 0" }));
  expect(screen.getByRole("button", { name: "value 1" })).toBeInTheDocument();
  expect(lines).not.toHaveBeenCalled();

  const state = store?.getState();
  if (!state) throw new Error("Missing live store");
  await act(async () => transport.push(nextFrame(state, { "cpu.total": 91 })));
  expect(lines).toHaveBeenCalled();
});
