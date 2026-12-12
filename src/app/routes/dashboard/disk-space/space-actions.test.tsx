/** Navigation and delayed commands through the dashboard route. */
import { createMockTransport } from "@core/mock-transport";
import { act, screen, within } from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { expect, it, vi } from "vitest";
import DiskSpaceRoute from "./route";

it("ignores a delayed copy failure after copying another row", async () => {
  const transport = createMockTransport({ spaceScan: "/", autoTick: false });
  const { user } = renderWithProviders(<DiskSpaceRoute />, {
    transport,
    route: "/?vol=/",
  });
  const original = transport.diskSpacePath;
  let rejectPath: (error: Error) => void = () => {};
  const path = new Promise<string>((_, reject) => {
    rejectPath = reject;
  });
  vi.spyOn(transport, "diskSpacePath")
    .mockImplementationOnce(async () => ({
      status: "ok",
      data: await path,
    }))
    .mockImplementation(original);
  await user.click(
    await screen.findByRole("button", { name: "Copy the path of Users" })
  );
  await user.click(
    screen.getByRole("button", { name: "Copy the path of Applications" })
  );
  await act(async () => rejectPath(new Error("late failure")));
  expect(await navigator.clipboard.readText()).toBe("/Applications");
  expect(
    within(screen.getByRole("row", { name: /^Applications,/ })).getByText(
      "Path copied"
    )
  ).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("offers the named nearest folder when a largest file parent is folded", async () => {
  const transport = createMockTransport({ spaceScan: "/", autoTick: false });
  const locate = transport.diskSpaceLocate;
  transport.diskSpaceLocate = (host, id) =>
    locate(host, id, ["Users", "missing"], null);
  const { user } = renderWithProviders(<DiskSpaceRoute />, {
    transport,
    route: "/?vol=/&tab=largest",
  });
  await user.click(
    await screen.findByRole("button", { name: "Actions for census.parquet" })
  );
  await user.click(screen.getByRole("menuitem", { name: "Show in Contents" }));
  await user.click(
    await screen.findByRole("button", { name: "Show nearest folder · Users" })
  );
  expect(
    await screen.findByRole("heading", { name: "In Users" })
  ).toHaveFocus();
  await user.click(
    screen.getByRole("button", { name: "Back to Largest files" })
  );
  expect(
    await screen.findByRole("row", { name: /census.parquet/ })
  ).toHaveFocus();
});

it("ignores a clipboard refusal after a newer write succeeds", async () => {
  const { user } = renderWithProviders(<DiskSpaceRoute />, {
    route: "/?vol=/",
    transportOptions: { spaceScan: "/" },
  });
  let fail: (cause: Error) => void = () => {};
  const held = new Promise<void>((_, reject) => {
    fail = reject;
  });
  const clipboard = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockImplementationOnce(() => held);
  try {
    await user.click(
      await screen.findByRole("button", { name: "Copy the path of Users" })
    );
    await user.click(
      screen.getByRole("button", { name: "Copy the path of Applications" })
    );
    await act(async () => fail(new Error("denied")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await navigator.clipboard.readText()).toBe("/Applications");
    expect(
      within(screen.getByRole("row", { name: /^Applications,/ })).getByText(
        "Path copied"
      )
    ).toBeVisible();
  } finally {
    clipboard.mockRestore();
  }
});

it.each([0, 2])(
  "focuses the heading when a largest file has %i visible matches",
  async (count) => {
    const transport = createMockTransport({ spaceScan: "/", autoTick: false });
    const read = transport.diskSpaceSubtree;
    transport.diskSpaceSubtree = async (...args) => {
      const result = await read(...args);
      if (result.status === "error" || result.data.folder.name !== "data")
        return result;
      const children = result.data.children.flatMap((node) =>
        node.name === "census.parquet"
          ? Array.from({ length: count }, (_, i) => ({
              ...node,
              id: 100000 + i,
            }))
          : [node]
      );
      return { status: "ok", data: { ...result.data, children } };
    };
    const { user } = renderWithProviders(<DiskSpaceRoute />, {
      route: "/?vol=/&tab=largest",
      transport,
    });
    await user.click(
      await screen.findByRole("button", { name: "Actions for census.parquet" })
    );
    await user.click(
      screen.getByRole("menuitem", { name: "Show in Contents" })
    );
    expect(
      await screen.findByText(
        count
          ? "More than one file has this name."
          : "Included in smaller items."
      )
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "In data" })).toHaveFocus();
  }
);
