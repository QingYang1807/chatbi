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

// Average the two substitution orders of revenue = quantity * ticket.
// Use the same integer denominator for both components until the control
// check. Rounding the two average tickets first can fabricate a residual.
export function symmetricEffects(current: number, previous: number, count: number, priorCount: number) {
  if (![count, priorCount].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("本期和对比期都须有有效订单。")
  }
  const scale = precision([current, previous])
  const sales = BigInt(Math.round(current * scale))
  const prior = BigInt(Math.round(previous * scale))
  const a = BigInt(count)
  const b = BigInt(priorCount)
  const quantity = (a - b) * (sales * b + prior * a)
  const ticket = (a + b) * (sales * b - prior * a)
  const denominator = 2n * a * b
  const difference = quantity + ticket - (sales - prior) * denominator
  const value = (numerator: bigint) => Number(numerator) / Number(denominator * BigInt(scale))
  if (difference !== 0n) throw new Error(`量价贡献差额 ${value(difference)}，已停止发布。`)
  return {
    quantity: value(quantity),
    ticket: value(ticket),
    difference: value(difference),
    delta: sum([current, -previous]),
  }
}
