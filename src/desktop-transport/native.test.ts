import type { WindowVisibilityChanged } from "@core/generated/types";
import type { Event } from "@tauri-apps/api/event";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { createTauriTransport } from "./native";

const listeners = new Map<
  number,
  { kind: string; label: string | undefined }
>();

function registerListener(args: unknown) {
  if (
    typeof args !== "object" ||
    args === null ||
    !("target" in args) ||
    !("handler" in args) ||
    typeof args.handler !== "number"
  )
    throw new Error("Invalid event registration");
  const target = args.target;
  if (
    typeof target !== "object" ||
    target === null ||
    !("kind" in target) ||
    typeof target.kind !== "string"
  )
    throw new Error("Invalid event target");
  listeners.set(args.handler, {
    kind: target.kind,
    label:
      "label" in target && typeof target.label === "string"
        ? target.label
        : undefined,
  });
  return args.handler;
}

function installEventBackend() {
  mockIPC((command, args) => {
    if (command === "plugin:event|listen") return registerListener(args);
    if (
      command === "plugin:event|unlisten" &&
      args &&
      "eventId" in args &&
      typeof args.eventId === "number"
    )
      listeners.delete(args.eventId);
    return undefined;
  });
}

// Native emit_to reaches both its own target and EventTarget::Any registrations.
function emitTo(label: string, visible: boolean) {
  const internals: unknown = Reflect.get(window, "__TAURI_INTERNALS__");
  if (
    typeof internals !== "object" ||
    internals === null ||
    !("runCallback" in internals) ||
    typeof internals.runCallback !== "function"
  )
    throw new Error("Tauri mock callbacks are not installed");
  for (const [id, target] of listeners) {
    if (target.kind !== "Any" && target.label !== label) continue;
    const event: Event<WindowVisibilityChanged> = {
      event: "window-visibility-changed",
      id,
      payload: { visible },
    };
    internals.runCallback(id, event);
  }
}

afterEach(() => {
  listeners.clear();
  clearMocks();
});

it("delivers native visibility only to the transport's own window", async () => {
  installEventBackend();
  mockWindows("dashboard");
  const dashboard = vi.fn();
  const offDashboard =
    createTauriTransport("dashboard").onWindowVisibility(dashboard);
  mockWindows("popover");
  const popover = vi.fn();
  const offPopover =
    createTauriTransport("popover").onWindowVisibility(popover);
  await vi.waitFor(() => expect(listeners.size).toBe(2));
  emitTo("dashboard", true);
  expect(dashboard).toHaveBeenCalledExactlyOnceWith(true);
  expect(popover).not.toHaveBeenCalled();
  emitTo("popover", false);
  expect(dashboard).toHaveBeenCalledTimes(1);
  expect(popover).toHaveBeenCalledExactlyOnceWith(false);
  offDashboard();
  await vi.waitFor(() => expect(listeners.size).toBe(1));
  emitTo("dashboard", false);
  expect(dashboard).toHaveBeenCalledTimes(1);
  offPopover();
});

it("reads visibility only once its listener is in place, so a change is never missed", async () => {
  mockWindows("popover");
  const commandsSeen: string[] = [];
  let register = () => {};
  mockIPC((command, args) => {
    commandsSeen.push(command);
    if (command === "window_visible") return true;
    if (command !== "plugin:event|listen") return undefined;
    return new Promise((resolve) => {
      register = () => resolve(registerListener(args));
    });
  });
  const transport = createTauriTransport("popover");
  transport.onWindowVisibility(() => {});
  const visible = transport.windowVisible();
  await vi.waitFor(() => expect(commandsSeen).toEqual(["plugin:event|listen"]));
  register();
  await expect(visible).resolves.toBe(true);
  expect(commandsSeen).toEqual(["plugin:event|listen", "window_visible"]);
});

it("does not answer for a window whose changes it cannot hear", async () => {
  mockWindows("popover");
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockIPC((command) => {
    if (command === "plugin:event|listen") throw new Error("ipc closed");
    return true;
  });
  const transport = createTauriTransport("popover");
  transport.onWindowVisibility(() => {});
  await expect(transport.windowVisible()).rejects.toThrow("ipc closed");
  vi.restoreAllMocks();
});
