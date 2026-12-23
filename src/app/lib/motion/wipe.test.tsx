import { render } from "@testing-library/react";
import { mockElementAnimate } from "@tests/test-utils";
import { useWipe } from "./wipe";

function Plot({ pending }: { pending: number }) {
  return (
    <div ref={useWipe<HTMLDivElement>(pending)}>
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
  const view = render(<Plot pending={pending} />);
  const moves = () =>
    animate.mock.calls.map(([frames, timing], i) => {
      const el = animate.mock.contexts[i] as unknown as HTMLElement;
      const { id, delay = 0 } = timing as KeyframeAnimationOptions;
      const travel = (frames as Keyframe[]).map(
        (f) => f.transform ?? f.opacity
      );
      return [Object.keys(el.dataset)[0], id, delay, ...travel];
    });
  const show = (next: number) => view.rerender(<Plot pending={next} />);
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

it("just shows the data when motion is off, and does not catch up later", () => {
  root.setProperty("--motion-wipe", "0ms");
  const { moves, show } = setup(1);
  vi.advanceTimersByTime(400);
  show(0);
  root.setProperty("--motion-wipe", "560ms");
  show(0);
  expect(moves()).toEqual([]);
});
