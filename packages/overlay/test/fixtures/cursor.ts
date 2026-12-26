export function collectRanges(iterator: Iterator<{ from: number; to: number; precise?: boolean }>) {
  const ranges: { from: number; to: number; precise?: boolean }[] = []
  for (let step = iterator.next(); !step.done; step = iterator.next()) ranges.push(step.value)
  return ranges
}
