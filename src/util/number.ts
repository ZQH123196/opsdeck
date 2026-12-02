/** 接口字段兜底：不是数字就当 0。接口形状变了要显式看见 0，不能静默变成 NaN。 */
export function numberOr0(value: unknown): number {
  return typeof value === 'number' ? value : 0
}
