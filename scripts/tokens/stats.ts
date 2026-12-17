export function error(estimate: number, reference: number) {
  const absolute = Math.abs(estimate - reference);
  return { absolute, percentage: reference === 0 ? null : (absolute * 100) / reference };
}
function summary(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    n: sorted.length,
    median: (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2,
    worst: sorted.at(-1)
  };
}
export function statistics(errors: ReturnType<typeof error>[]) {
  return {
    absolute: summary(errors.map((e) => e.absolute)),
    percentage: summary(errors.flatMap((e) => (e.percentage === null ? [] : [e.percentage])))
  };
}
