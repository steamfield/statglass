/**
 * The mock host's answer to `recentSamples` (D-165): raw rows from the mock ring for
 * the requested series. Until phase 4 lane c implements it, every host answers as an
 * older host would, `remote_unsupported`.
 */
import type { HostSamples, HostSamplesRequest } from "@core/generated/types";
import type { CommandResult } from "../transport/contracts";

/** Builds the mock transport's `recentSamples`. */
export function createMockRecentSamples(): (
  request: HostSamplesRequest
) => Promise<CommandResult<HostSamples>> {
  return async () => ({
    status: "error",
    error: {
      kind: "remote_unsupported",
      message: "This host does not send recent samples",
    },
  });
}
