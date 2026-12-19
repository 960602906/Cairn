export function isExpired(entry, now) {
  return entry.expiresAt <= now
}

export function purgeExpired(map, now) {
  for (const [key, entry] of map.entries()) {
    if (isExpired(entry, now)) map.delete(key)
  }
}
