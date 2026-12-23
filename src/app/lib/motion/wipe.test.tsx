import { render } from "@testing-library/react";
import { mockElementAnimate } from "@tests/test-utils";
import { useWipe } from "./wipe";

const SPAN_MS = 100_000;

function Plot({
  pending,
  endMs,
  loading = false,
}: {
  pending: number;
  endMs: number;
  loading?: boolean;
}) {
  const axis = { endMs, spanMs: SPAN_MS, stepMs: 1000, loading };
  return (
    <div ref={useWipe<HTMLDivElement>(pending, axis)}>
      <div data-wipe>
        <div data-testid="data" />
      </div>
      <div data-wipe-cover />
      <div data-wipe-edge />
      <div data-wipe-late />
    </div>
  );
}

const root = document.documentElement.style;
const TOKENS = {
  "--motion-fast": "150ms",
  "--motion-enter": "280ms",
  "--motion-wipe": "560ms",
};

beforeEach(() => {
  vi.useFakeTimers();
  for (const [name, value] of Object.entries(TOKENS))
    root.setProperty(name, value);
});
afterEach(() => {
  for (const name of Object.keys(TOKENS)) root.removeProperty(name);
  vi.useRealTimers();
});

/** What moved: the element's marker, its keyframes and when. */
function setup(pending: number) {
  const animate = mockElementAnimate();
  const view = render(<Plot pending={pending} endMs={SPAN_MS} />);
  const moves = () =>
    animate.mock.calls.map(([frames, timing], i) => {
      const el = animate.mock.contexts[i] as unknown as HTMLElement;
      const { id, delay = 0 } = timing as KeyframeAnimationOptions;
      const travel = (frames as Keyframe[]).map(
        (f) => f.transform ?? f.opacity
      );
      return [Object.keys(el.dataset)[0], id, delay, ...travel];
    });
  const show = (next: number, endMs = SPAN_MS) =>
    view.rerender(<Plot pending={next} endMs={endMs} />);
  return { moves, show };
}

const at = (percent: number) => `translateX(${percent}%)`;

it("uncovers the first data from now toward the past, then shows its marks", () => {
  const { moves, show } = setup(1);
  vi.advanceTimersByTime(400);
  show(0);
  expect(moves()).toEqual([
    ["wipe", "wipe", 0, at(100), at(0)],
    // The data moves against its clip, so it stands still on screen.
    ["testid", "wipe", 0, at(-100), at(-0)],
    ["wipeCover", "wipe", 0, at(0), at(-100)],
    ["wipeEdge", "wipe", 0, at(100), at(0)],
    ["wipeLate", "wipe-fade", 280, 0, 1],
  ]);
});

it("uncovers only the part that arrived when more is still on its way", () => {
  const { moves, show } = setup(0.75);
  vi.advanceTimersByTime(3000);
  show(0.5);
  expect(moves()).toEqual([
    ["wipe", "wipe", 0, at(75), at(50)],
    ["testid", "wipe", 0, at(-75), at(-50)],
    ["wipeCover", "wipe", 0, at(-25), at(-50)],
    ["wipeEdge", "wipe", 0, at(75), at(50)],
  ]);
});

it("only fades data in when it came before the loading sweep began", () => {
  const { moves, show } = setup(1);
  vi.advanceTimersByTime(100);
  show(0);
  expect(moves()).toEqual([["wipe", "wipe-fade", 0, 0, 1]]);
});

it("does not move a chart mounted with data, or replay an arrival", () => {
  const { moves, show } = setup(0);
  show(0);
  expect(moves()).toEqual([]);
  show(1);
  expect(moves()).toEqual([]);
  vi.advanceTimersByTime(400);
  show(0);
  const once = moves().length;
  expect(once).toBeGreaterThan(0);
  show(0);
  expect(moves()).toHaveLength(once);
});

it("stays still while the loading part scrolls out, then uncovers what arrives", () => {
  const { moves, show } = setup(0.5);
  for (let tick = 1; tick <= 10; tick++)
    show(0.5 - tick / 100, SPAN_MS + tick * 1000);
  expect(moves()).toEqual([]);
  show(0.2, SPAN_MS + 10_000);
  expect(moves()[0]).toEqual(["wipe", "wipe", 0, at(40), at(20)]);
});

it("stays still while live rows scroll into a plot that is all on its way", () => {
  const { moves, show } = setup(1);
  for (let tick = 1; tick <= 3; tick++)
    show(1 - tick / 100, SPAN_MS + tick * 1000);
  expect(moves()).toEqual([]);
});

it("uncovers the first answer wherever its axis ends", () => {
  const animate = mockElementAnimate();
  const view = render(<Plot pending={1} endMs={0} loading />);
  vi.advanceTimersByTime(400);
  view.rerender(<Plot pending={0} endMs={9e12} />);
  expect(animate).toHaveBeenCalled();
});

it("just shows the data when motion is off, and does not catch up later", () => {
  root.setProperty("--motion-wipe", "0ms");
  const { moves, show } = setup(1);
  vi.advanceTimersByTime(400);
  show(0);
  root.setProperty("--motion-wipe", "560ms");
  show(0);
  expect(moves()).toEqual([]);
});
