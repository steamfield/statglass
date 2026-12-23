import { jest } from "@jest/globals";
import * as chart from "@/module/module-chart";

/** Observe renders while leaving the real chart and its reads in place. */
export function observeChartRenders() {
  return jest.spyOn(chart, "ModuleChart");
}
