import { expect, it } from "vitest";
import { error, statistics } from "./stats.js";
it("reports absolute error and relative error in percent, without treating missing counts as zero", () => {
  expect(error(80, 100)).toEqual({ absolute: 20, percentage: 20 });
  expect(error(10, 0)).toEqual({ absolute: 10, percentage: null });
  expect(statistics([])).toEqual({ absolute: null, percentage: null });
  expect(statistics([error(10, 0), error(110, 100), error(15, 10), error(20, 40)])).toEqual({
    absolute: { n: 4, median: 10, worst: 20 },
    percentage: { n: 3, median: 50, worst: 50 }
  });
});
