const RETRIES = 2

export function stage(name, fn) {
  return { name, fn }
}

export async function run(stages, input) {
  let value = input
  for (const item of stages) {
    let attempt = 0
    for (;;) {
      try {
        value = await item.fn(value)
        break
      } catch (error) {
        attempt += 1
        if (attempt > RETRIES) throw error
      }
    }
  }
  return value
}
