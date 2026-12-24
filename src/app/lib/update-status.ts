import type { UpdateStatus } from "@core/generated/types";

const INSTALLABLE = [
  "available",
  "downloaded",
  "waiting",
  "needs_authorization",
] as const;
type InstallableStatus = Extract<
  UpdateStatus,
  { kind: (typeof INSTALLABLE)[number] }
>;

/** True while a newer version is waiting for the user to install it. */
export function isInstallable(
  status: UpdateStatus
): status is InstallableStatus {
  return (INSTALLABLE as readonly string[]).includes(status.kind);
}
