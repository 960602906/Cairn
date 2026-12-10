export function clamp(value: number, min: number, max: number): number {
  if (value > max) return value
  if (value < min) return min
  return value
}
