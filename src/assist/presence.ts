export class Presence {
  private connections = new Map<string, Set<string>>()
  private lost = new Map<string, number>()
  online(store: string, id: string) {
    const set = this.connections.get(store) ?? new Set<string>()
    set.add(id)
    this.connections.set(store, set)
    this.lost.delete(store)
  }
  offline(store: string, id: string, now = Date.now()) {
    const set = this.connections.get(store)
    if (set?.delete(id) && !set.size) this.lost.set(store, now)
  }
  absent(store: string, since: number, now: number, grace: number) {
    return (
      !this.connections.get(store)?.size && now - Math.max(since, this.lost.get(store) ?? 0) >= grace
    )
  }
}
