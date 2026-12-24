import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type BrowserContext, type Page } from 'playwright'
import { safeDir, type Config } from '../config/index.js'
import { uuid, parse } from '../middleware/validation.js'
import type { Notify } from '../types/index.js'
import { AppError, conflict } from '../utils/errors.js'

export const testAccount = '00000000-0000-4000-8000-000000000001'
export function detectChrome(override?: string) {
  const locations = override
    ? [override]
    : [
        ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
          .filter(Boolean)
          .map((dir) => join(dir!, 'Google', 'Chrome', 'Application', 'chrome.exe')),
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/google-chrome',
      ]
  return locations.find((p) => existsSync(p))
}
type Handle = {
  store: string
  account: string
  jobId: string | null
  openedAt: number
  context?: BrowserContext
  page?: Page
  closing: boolean
  ready?: Promise<Page>
  closeTask?: Promise<void>
}
export class BrowserManager {
  readonly executable: string | undefined
  private handles = new Map<string, Handle>()
  onLost: (store: string, job: string) => void = () => {}
  constructor(
    private config: Config,
    private notify: Notify,
  ) {
    this.executable = detectChrome(config.chromePath)
  }
  get count() {
    return this.handles.size
  }
  private describe(h: Handle) {
    return {
      accountId: h.account,
      jobId: h.jobId,
      openedAt: h.openedAt,
      status: h.closing ? 'CLOSING' : h.page && !h.page.isClosed() ? 'OPEN' : 'STARTING',
      test: !h.jobId,
    }
  }
  list(store: string) {
    return [...this.handles.values()].filter((h) => h.store === store).map((h) => this.describe(h))
  }
  profile(store: string, account: string) {
    return safeDir(this.config.profileRoot, join(parse(uuid, store), parse(uuid, account)))
  }
  page(store: string, account: string) {
    return this.handles.get(store + '/' + account)?.page
  }
  allowed(raw: string) {
    try {
      const url = new URL(raw)
      return (
        url.origin === this.config.origin &&
        !url.username &&
        !url.password &&
        !url.search &&
        ['/mock', '/mock/site.css', '/mock/site.js'].includes(url.pathname)
      )
    } catch {
      return false
    }
  }
  async open(store: string, account: string, jobId: string | null) {
    const dir = this.profile(store, account)
    const key = store + '/' + account
    if (this.handles.has(key)) throw conflict('PROFILE_IN_USE')
    if (this.count >= this.config.maxJobs) throw conflict('BROWSER_LIMIT')
    if (!this.executable) throw new AppError(503, 'CHROME_NOT_FOUND')
    const handle: Handle = { store, account, jobId, openedAt: Date.now(), closing: false }
    this.handles.set(key, handle)
    handle.ready = this.launch(handle, dir, this.executable)
    try {
      return await handle.ready
    } catch (error) {
      if (handle.context) {
        handle.closing = true
        await handle.context.close()
      }
      if (this.handles.get(key) === handle) this.handles.delete(key)
      if (String(error).match(/ProcessSingleton|profile.*in use|user data directory is already in use/i))
        throw conflict('PROFILE_IN_USE')
      throw new AppError(503, 'CHROME_LAUNCH_FAILED')
    }
  }
  private async launch(h: Handle, dir: string, executablePath: string) {
    const ctx = await chromium.launchPersistentContext(dir, {
      executablePath,
      headless: this.config.headless,
      acceptDownloads: false,
      serviceWorkers: 'block',
      viewport: null,
      timeout: 25000,
      args: [
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-extensions',
      ],
    })
    h.context = ctx
    ctx.setDefaultTimeout(8000)
    ctx.on('close', () => {
      const key = h.store + '/' + h.account
      if (this.handles.get(key) !== h) return
      this.handles.delete(key)
      this.notify(h.store, 'browser.closed', {
        ...this.describe(h),
        status: 'CLOSED',
        unexpected: !h.closing,
      })
      if (!h.closing && h.jobId) this.onLost(h.store, h.jobId)
    })
    await ctx.route('**/*', (route) => {
      const req = route.request()
      if (
        req.method() === 'GET' &&
        this.allowed(req.url()) &&
        (!req.isNavigationRequest() || req.url() === this.config.origin + '/mock')
      )
        return route.continue()
      return route.abort('blockedbyclient')
    })
    await ctx.routeWebSocket('**/*', (ws) => ws.close())
    const page = ctx.pages()[0] ?? (await ctx.newPage())
    h.page = page
    for (const extra of ctx.pages().slice(1)) await extra.close()
    ctx.on('page', (extra) => {
      if (extra !== page) void extra.close().catch(() => {})
    })
    const lost = () => {
      if (!h.closing)
        void ctx.close().catch(() => {
          if (h.jobId) this.onLost(h.store, h.jobId)
        })
    }
    page.on('close', lost)
    page.on('crash', lost)
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && frame.url() !== this.config.origin + '/mock') lost()
    })
    if (!h.closing) this.notify(h.store, 'browser.opened', this.describe(h))
    return page
  }
  async openTest(store: string) {
    const page = await this.open(store, testAccount, null)
    try {
      await page.goto(this.config.origin + '/mock', { waitUntil: 'domcontentloaded' })
      await page.locator('[data-stage="email"]').waitFor()
      return this.list(store).find((b) => b.test)!
    } catch {
      await this.close(store, testAccount)
      throw new AppError(503, 'MOCK_UNAVAILABLE')
    }
  }
  async close(store: string, account: string) {
    const h = this.handles.get(store + '/' + account)
    if (!h) return
    if (!h.closeTask) {
      h.closing = true
      h.closeTask = (async () => {
        await h.ready?.catch(() => {})
        await h.context?.close()
        if (this.handles.get(store + '/' + account) === h) throw conflict('CLOSE_UNCERTAIN')
      })().catch((e) => {
        h.closeTask = undefined
        throw e
      })
    }
    await h.closeTask
  }
  async shutdown() {
    await Promise.all([...this.handles.values()].map((h) => this.close(h.store, h.account)))
  }
}
