import type { SpaceReport, SpaceVisibility } from "@core/generated/types";
import { describe, expect, it } from "vitest";
import { hiddenNote, otherHint, unreadableFolders } from "./hidden";

const ci = { path: "/home/ci", owner: "ci" };
const root = { path: "/root", owner: "root" };
const audit = { path: "/etc/audit", owner: null };

function report(
  visibility: Pick<SpaceVisibility, "denied" | "hidden"> | null,
  unreadable = visibility?.denied ?? 0
): SpaceReport {
  return {
    id: 1,
    volume: {
      mount: "/",
      name: "/",
      is_boot: true,
      used_bytes: 100,
      total_bytes: 200,
      protected: [],
    },
    finished_ms: 0,
    duration_ms: 0,
    items: 0,
    used_bytes: 100,
    files_bytes: 60,
    volumes_bytes: 0,
    other_bytes: 40,
    unreadable,
    unreadable_paths: ["home/ci", "root"].slice(0, unreadable),
    skipped: [],
    truncated: false,
    visibility: visibility && {
      account: "riley",
      sudo: "available",
      ...visibility,
    },
  };
}

describe("naming the folders an account can't read", () => {
  it.each([
    {
      case: "one folder",
      denied: 1,
      hidden: [ci],
      note: "/home/ci, which riley can't read",
      hint: "Includes /home/ci, which riley can't read",
    },
    {
      case: "two folders",
      denied: 2,
      hidden: [ci, root],
      note: "2 folders riley can't read, including /home/ci",
      hint: "Includes /home/ci and /root, which riley can't read",
    },
    {
      case: "one more than the hint names",
      denied: 3,
      hidden: [ci, root, audit],
      note: "3 folders riley can't read, including /home/ci",
      hint: "Includes /home/ci, /root and 1 more folder riley can't read",
    },
    {
      case: "more than the host listed",
      denied: 5_000,
      hidden: [ci, root, audit],
      note: "5000 folders riley can't read, including /home/ci",
      hint: "Includes /home/ci, /root and 4998 more folders riley can't read",
    },
    {
      case: "a count with no folder listed",
      denied: 4,
      hidden: [],
      note: "4 folders riley can't read",
      hint: "Includes 4 folders riley can't read",
    },
  ])("words $case", ({ denied, hidden, note, hint }) => {
    expect(hiddenNote(report({ denied, hidden }))).toBe(note);
    expect(otherHint(report({ denied, hidden }))).toBe(hint);
  });

  it.each([
    ["the host doesn't say who scanned", null],
    ["no folder was denied", { denied: 0, hidden: [] }],
  ])("says nothing when %s, even with unreadable folders", (_, visibility) => {
    expect(hiddenNote(report(visibility, 35))).toBeNull();
    expect(otherHint(report(visibility, 35))).toBeNull();
  });
});

describe("the list of unreadable folders", () => {
  it("lists denied folders with their owners and counts the rest", () => {
    expect(
      unreadableFolders(report({ denied: 35, hidden: [ci, audit] }, 40))
    ).toEqual({ listed: ["/home/ci, owned by ci", "/etc/audit"], more: 38 });
  });

  it.each([
    ["the host doesn't say who scanned", null],
    ["no folder was denied", { denied: 0, hidden: [] }],
  ])("lists the unreadable paths when %s", (_, visibility) => {
    expect(unreadableFolders(report(visibility, 35))).toEqual({
      listed: ["Could not read /home/ci", "Could not read /root"],
      more: 33,
    });
  });
});
