/** Framework-agnostic value store; the only thing that ships in prod bundles. */
export class ControlStore {
  private values = new Map<string, unknown>()
  private versions = new Map<string, number>()
  private listeners = new Map<string, Set<() => void>>()
  private batchDepth = 0
  private pendingListeners: Set<() => void> | null = null

  has(key: string): boolean {
    return this.values.has(key)
  }

  get(key: string): unknown {
    return this.values.get(key)
  }

  set(key: string, value: unknown): void {
    if (Object.is(this.values.get(key), value)) return
    this.values.set(key, value)
    this.versions.set(key, (this.versions.get(key) ?? 0) + 1)
    const set = this.listeners.get(key)
    if (!set) return
    if (this.batchDepth > 0) {
      this.pendingListeners ??= new Set()
      for (const fn of set) this.pendingListeners.add(fn)
      return
    }
    // Sets tolerate delete-during-iteration, so no defensive copy per change
    for (const fn of set) fn()
  }

  /** Coalesces notifications across multiple `set` calls so each subscriber re-renders once. */
  batch(fn: () => void): void {
    this.batchDepth++
    try {
      fn()
    } finally {
      this.batchDepth--
      if (this.batchDepth === 0 && this.pendingListeners) {
        const toNotify = this.pendingListeners
        this.pendingListeners = null
        for (const listener of toNotify) listener()
      }
    }
  }

  /** monotonically increasing across a set of keys; cheap change detection for snapshots */
  version(keys: readonly string[]): number {
    let sum = 0
    for (const k of keys) sum += this.versions.get(k) ?? 0
    return sum
  }

  subscribe(keys: readonly string[], fn: () => void): () => void {
    for (const k of keys) {
      let set = this.listeners.get(k)
      if (!set) {
        set = new Set()
        this.listeners.set(k, set)
      }
      set.add(fn)
    }
    return () => {
      for (const k of keys) {
        const set = this.listeners.get(k)
        if (!set) continue
        set.delete(fn)
        if (set.size === 0) this.listeners.delete(k)
      }
    }
  }
}
