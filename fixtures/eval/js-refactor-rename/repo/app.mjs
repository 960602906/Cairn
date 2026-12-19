import { add } from './math.mjs'

export function total(values) {
  return values.reduce((acc, value) => add(acc, value), 0)
}
