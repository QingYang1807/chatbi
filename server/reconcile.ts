type Totals = { total: number; previous?: number }

// All operands use the same decimal scale. Refuse totals that cannot round-trip
// through a safe integer, rather than silently losing cents in the UI.
export function precision(values: number[]) {
  const places = values.reduce((max, value) => {
    const [part, exponent] = value.toString().split("e")
    return Math.max(max, (part.split(".")[1]?.length ?? 0) - Number(exponent ?? 0))
  }, 0)
  if (places > 12) throw new Error("金额精度超过 12 位小数，请先统一精度。")
  const scale = 10 ** places
  if (values.some((v) => !Number.isSafeInteger(Math.round(v * scale))))
    throw new Error("金额超出可核算精度，请更换单位。")
  return scale
}

export function sum(values: number[]) {
  const scale = precision(values)
  const total = values.reduce((a, b) => a + BigInt(Math.round(b * scale)), 0n)
  if (!Number.isSafeInteger(Number(total))) throw new Error("金额超出可核算精度，请更换单位。")
  return Number(total) / scale
}

export function reconcile(result: Totals, controlTotals: Totals) {
  const difference = sum([result.total, -controlTotals.total])
  const previousDifference = sum([result.previous ?? 0, -(controlTotals.previous ?? 0)])
  const ok =
    difference === 0 &&
    previousDifference === 0 &&
    (result.previous === undefined) === (controlTotals.previous === undefined)
  return { ok, difference, previousDifference }
}
