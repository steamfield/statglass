import { createMockTransport } from "@core/mock-transport";
import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { renderWithProviders } from "../../../../../tests/test-utils";
import ProcessesRoute from "./route";

it("keeps process search intact and shows only the exact TCP binding on request", async () => {
  const { user } = renderWithProviders(<ProcessesRoute />);
  await screen.findByRole("cell", { name: /Xcode/ });
  await user.type(screen.getByRole("searchbox"), "3000");
  await user.click(
    await screen.findByRole("button", { name: "Show port 3000" })
  );
  const row = await screen.findByRole("button", {
    name: /Port 3000, node, PID 5531, 127.0.0.1/,
  });
  expect(screen.queryByRole("button", { name: /Port 5173/ })).toBeNull();
  await user.click(row);
  expect(screen.getByText("main")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Copy address" }));
  expect(await screen.findByText("Copied")).toBeVisible();
  expect(await navigator.clipboard.readText()).toBe("127.0.0.1:3000");
  await user.clear(screen.getByRole("searchbox"));
  await user.click(screen.getByRole("button", { name: /Port 5173/ }));
  await user.click(screen.getByRole("button", { name: "Copy address" }));
  await screen.findByText("Copied");
  expect(await navigator.clipboard.readText()).toBe("[::1]:5173");
  await user.click(screen.getByRole("button", { name: /Port 5432/ }));
  expect(screen.queryByRole("button", { name: "Open as HTTP" })).toBeNull();
  await user.click(screen.getByRole("radio", { name: "All processes" }));
  expect(screen.getByRole("searchbox")).toHaveValue("3000");
});

it("keeps incomplete reads distinct from empty results and retries failures", async () => {
  const transport = createMockTransport();
  const read = transport.readListeners;
  transport.readListeners = async () => ({
    status: "error",
    error: { kind: "internal", message: "denied" },
  });
  const { user } = renderWithProviders(<ProcessesRoute />, { transport });
  await user.click(await screen.findByRole("radio", { name: "Ports" }));
  expect(await screen.findByText("Couldn’t read listeners")).toBeVisible();
  transport.readListeners = async (host, port) => {
    const r = await read(host, port);
    if (r.status === "ok")
      r.data = { ...r.data, rows: [], unreadable: 2, truncated: true };
    return r;
  };
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(
    await screen.findByText("Some processes could not be read (2)")
  ).toBeVisible();
  expect(
    screen.getByText("No matching TCP listener visible to your account")
  ).toBeVisible();
  await user.type(screen.getByRole("searchbox"), "3000");
  transport.readListeners = read;
  await user.click(screen.getByRole("button", { name: "Show port 3000" }));
  const table = await screen.findByRole("table", { name: "TCP listeners" });
  expect(
    await within(table).findByRole("button", { name: /Port 3000/ })
  ).toBeVisible();
});

it("hides the view in the sandboxed edition", async () => {
  const transport = createMockTransport({ scenarios: ["appstore"] });
  const { user } = renderWithProviders(<ProcessesRoute />, { transport });
  await screen.findByRole("cell", { name: /Xcode/ });
  await user.type(screen.getByRole("searchbox"), "5432");
  expect(screen.queryByRole("radio", { name: "Ports" })).toBeNull();
  expect(screen.queryByText("Show port 5432")).toBeNull();
});
