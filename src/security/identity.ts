import { randomBytes, timingSafeEqual, createHash } from 'node:crypto'
import type { Tenant } from '../types/index.js'
import { AppError } from '../utils/errors.js'

export const digest = (str: string) => createHash('sha256').update(str).digest()
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b))
const ticket = () => randomBytes(32).toString('base64url')
export type Principal = { storeId: string; kind: 'service' | 'operator'; expires: number }
export class Identity {
  private sessions = new Map<string, Principal>()
  private links = new Map<string, Principal>()
  constructor(private tenants: Tenant[]) {}
  private active(map: Map<string, Principal>, key: string) {
    const found = map.get(key)
    if (found && found.expires > Date.now()) return found
    map.delete(key)
  }
  identify(authorization?: string, cookie?: string): Principal | undefined {
    if (authorization) {
      const t = this.tenants.find((t) => same('Bearer ' + t.token, authorization))
      if (t) return { storeId: t.storeId, kind: 'service', expires: Infinity }
      return
    }
    if (cookie) return this.active(this.sessions, cookie)
  }
  signIn(password: string) {
    const tenant = this.tenants.find((t) => same(t.password, password))
    if (!tenant) throw new AppError(401, 'UNAUTHORIZED')
    return this.session(tenant.storeId)
  }
  private session(storeId: string) {
    this.prune()
    const token = ticket()
    this.sessions.set(token, { storeId, kind: 'operator', expires: Date.now() + 8 * 3600_000 })
    return token
  }
  launch(storeId: string) {
    this.prune()
    const code = ticket()
    this.links.set(code, { storeId, kind: 'operator', expires: Date.now() + 30000 })
    return code
  }
  redeem(code: string) {
    const p = this.active(this.links, code)
    this.links.delete(code)
    if (!p) throw new AppError(401, 'LINK_EXPIRED')
    return this.session(p.storeId)
  }
  logout(cookie: string) {
    this.sessions.delete(cookie)
  }
  private prune() {
    for (const map of [this.sessions, this.links]) for (const key of map.keys()) this.active(map, key)
  }
}
