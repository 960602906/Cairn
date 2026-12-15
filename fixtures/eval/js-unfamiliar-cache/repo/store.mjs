import { isExpired } from './ttl.mjs'

export class BoundedStore {
  constructor(capacity, now = () => Date.now()) {
    this.capacity = capacity
    this.now = now
    this.map = new Map()
  }

  get(key) {
    const entry = this.map.get(key)
    if (!entry) return undefined
    if (isExpired(entry, this.now())) {
      this.map.delete(key)
      return undefined
    }
    return entry.value
  }

  set(key, value, ttlMs) {
    const now = this.now()
    if (!this.map.has(key) && this.map.size >= this.capacity) {
      const oldest = this.map.keys().next().value
      if (oldest !== undefined) this.map.delete(oldest)
    }
    this.map.set(key, { value, expiresAt: now + ttlMs })
  }
}
