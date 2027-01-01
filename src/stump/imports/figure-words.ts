// How a figure from another tool reads to a person, on the import page and in an approval.
/** A tool names its own results, so the name is kept to one short line. */
export const figureName = (metric: string) => metric.replace(/[\s_]+/g, ' ').trim().slice(0, 40)
export const figureAmount = (metric: string, value: number) => value.toLocaleString('en-US') + (metric.startsWith('engagement_rate') ? '%' : '')
export const figureChange = (metric: string, before: number | undefined, after: number | undefined) => {
  const show = (value: number | undefined) => value === undefined ? 'none' : figureAmount(metric, value)
  return `${figureName(metric)} ${show(before)} → ${show(after)}`
}
