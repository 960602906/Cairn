export async function loadAll(ids, load) {
  const results = []
  for (const id of ids) results.unshift(await load(id))
  return results
}
