import { it, expect, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, secret, temp } from '../support.js'
import { SavedProfiles } from '../../src/browser/saved-profiles.js'

function chromeFolder(root: string, name = 'Default') {
  mkdirSync(join(root, name), { recursive: true })
  writeFileSync(join(root, name, 'Preferences'), '{}')
}
const index = '/browsers/profiles'
const action = (destination = 'chrome') => ({ requestId: randomUUID(), destination })

it('only opens an explicit email binding and never creates a missing profile', async () => {
  const data = temp()
  const saas = randomUUID(),
    emailId = randomUUID()
  const f = await fixture(
    {
      STAFF_MODE: 'local',
      STAFF_BRIDGE_TOKEN: secret(),
      STAFF_SAAS_STORE_ID: saas,
      LOCALAPPDATA: data.dir,
    },
    false,
  )
  try {
    const launch = vi.spyOn(f.netflix, 'launch').mockResolvedValue()
    const login = async (password: string) => {
      const res = await f.call('/session', { password }, '')
      return { cookie: 'bot_session=' + res.cookies[0]!.value }
    }
    const a = await login(f.a.password),
      b = await login(f.b.password)
    const call = (path: string, body?: unknown, headers = a) => f.call(index + path, body, '', headers)
    const account = f.db.manual.create(f.a.storeId, 'Test-account', 'staff@example.invalid')
    f.db.manual.opened(f.a.storeId, account.accountId)
    const dir = join(data.dir, 'StreamingRental', 'ChromeProfiles', saas, emailId)
    const old = join(f.config.profileRoot, 'manual-netflix', f.a.storeId, account.accountId)
    chromeFolder(old)
    expect((await call('')).json().profiles).toEqual([])
    expect(existsSync(dir)).toBe(false)
    chromeFolder(dir)
    writeFileSync(
      join(dir, 'Local State'),
      JSON.stringify({ profile: { info_cache: { Default: { user_name: account.email } } } }),
    )
    // Neither a historical browser folder nor a manual Netflix email is a binding.
    expect((await call('')).json().profiles).toEqual([])
    f.db.manual.linkChrome(
      f.a.storeId,
      saas,
      emailId,
      undefined,
      createHash('sha256').update(account.email!).digest('hex'),
    )
    expect((await f.call(index)).statusCode).toBe(403)
    expect((await f.call(index, undefined, '')).statusCode).toBe(401)
    expect((await call('', undefined, b)).json().profiles).toEqual([])
    const list = (await call('')).json().profiles
    expect(list).toHaveLength(1)
    expect(list[0]).toEqual({
      kind: 'linked',
      label: account.email,
      email: account.email,
      id: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    const path = '/' + list[0].id + '/open'
    expect((await call(path, action(), b)).statusCode).toBe(404)
    expect((await f.call(index + path, action())).statusCode).toBe(403)
    expect((await call(path, action('file:///tmp'))).statusCode).toBe(400)
    expect((await call(path, { ...action(), profile: 'Default' })).statusCode).toBe(400)
    expect(launch).not.toHaveBeenCalled()
    const payload = action()
    for (let i = 0; i < 2; i++) expect((await call(path, payload)).statusCode).toBe(200)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(launch.mock.calls[0]?.[1][0]).toBe('--user-data-dir=' + dir)
    expect(launch.mock.calls[0]?.[1].at(-1)).toBe('chrome://newtab/')
    expect(f.db.manual.get(f.a.storeId, account.accountId).status).toBe('PENDING')
    renameSync(dir, dir + '-moved')
    expect((await call(path, action())).statusCode).toBe(404)
    expect(existsSync(dir)).toBe(false)
    expect(launch).toHaveBeenCalledTimes(1)
  } finally {
    await f.finish()
    data.remove()
  }
})

it('uses the exact paired Chrome account, skips unrelated profiles and blocks a changed identity or claimed desktop', async () => {
  const data = temp()
  const saas = randomUUID(),
    emailId = randomUUID(),
    email = 'bound@example.invalid'
  const f = await fixture(
    {
      STAFF_MODE: 'local',
      STAFF_BRIDGE_TOKEN: secret(),
      STAFF_SAAS_STORE_ID: saas,
      LOCALAPPDATA: data.dir,
      NETFLIX_CHROME_PROFILE_OVERRIDES: JSON.stringify({
        [saas + '/' + emailId]: 'Profile 2',
        [randomUUID() + '/' + emailId]: 'Default',
      }),
    },
    false,
  )
  try {
    const native = join(data.dir, 'Google', 'Chrome', 'User Data')
    const state = (address: string) =>
      writeFileSync(
        join(native, 'Local State'),
        JSON.stringify({
          profile: {
            info_cache: {
              Default: { user_name: 'personal@example.invalid' },
              'Profile 2': { user_name: address },
            },
          },
        }),
      )
    chromeFolder(native, 'Profile 2')
    chromeFolder(native)
    state(email)
    const isolated = join(data.dir, 'StreamingRental', 'ChromeProfiles', saas, emailId)
    chromeFolder(isolated)
    chromeFolder(join(data.dir, 'StreamingRental', 'ChromeProfiles', randomUUID(), randomUUID()))
    const store = f.a.storeId
    const profile = f.db.manual.create(store, 'Netflix-01', email)
    f.db.manual.opened(store, profile.accountId)
    f.db.manual.finish(store, profile.accountId, true)
    // Simulate the first paired restart with an account from the old version.
    const saved = new SavedProfiles(f.config, f.db.manual, f.netflix)
    expect(f.db.manual.chromeLinks(store, saas)[0]?.emailHash).toBe(
      createHash('sha256').update(email).digest('hex'),
    )
    const copy = randomUUID()
    chromeFolder(join(data.dir, 'StreamingRental', 'ChromeProfiles', saas, copy))
    f.db.manual.linkChrome(
      store,
      saas,
      copy,
      undefined,
      createHash('sha256').update(email).digest('hex'),
    )
    f.db.manual.linkChrome(
      store,
      saas,
      randomUUID(),
      'Profile 2',
      createHash('sha256').update(email).digest('hex'),
    )
    expect(saved.list(store).map((p) => [p.kind, p.email])).toEqual([['linked', email]])
    expect(saved.list(f.b.storeId)).toEqual([])
    const launch = vi.spyOn(f.netflix, 'launch').mockResolvedValue()
    const session = await f.call('/session', { password: f.a.password }, '')
    const headers = { cookie: 'bot_session=' + session.cookies[0]!.value }
    const rows = (await f.call(index, undefined, '', headers)).json().profiles
    expect(JSON.stringify(rows)).not.toMatch(/personal|Profile 2|user-data-dir|User Data/)
    const open = (id: string, destination: string) =>
      f.call(index + '/' + id + '/open', action(destination), '', headers)
    expect((await open(rows[0].id, 'gmail')).statusCode).toBe(200)
    expect(launch.mock.calls[0]?.[1][0]).toBe('--profile-directory=Profile 2')
    expect(launch.mock.calls[0]?.[1].at(-1)).toBe(
      'https://mail.google.com/mail/?authuser=bound%40example.invalid#inbox',
    )
    expect(rows).toHaveLength(1)
    expect((await open(rows[0].id, 'netflix')).statusCode).toBe(200)
    expect(launch.mock.calls[1]?.[1].at(-1)).toBe('https://www.netflix.com/')
    expect((await open(rows[0].id, 'chrome')).statusCode).toBe(200)
    expect((await open(rows[0].id, 'disney')).statusCode).toBe(200)
    expect(launch.mock.calls[2]?.[1].at(-1)).toBe('chrome://newtab/')
    expect(launch.mock.calls[3]?.[1].at(-1)).toBe('https://www.disneyplus.com/')
    for (const [, args] of launch.mock.calls) expect(args[0]).toBe('--profile-directory=Profile 2')
    const oldId = createHash('sha256')
      .update(JSON.stringify([store, 'gmail', '--user-data-dir=' + isolated, email]))
      .digest('hex')
    expect((await open(oldId, 'gmail')).statusCode).toBe(404)
    state('other@example.invalid')
    expect(saved.list(store)).toEqual([])
    expect((await open(rows[0].id, 'gmail')).statusCode).toBe(404)
    const other = f.db.manual.create(store, 'Netflix-02')
    f.db.manual.claim(store, other.accountId, randomUUID())
    expect((await open(rows[0].id, 'chrome')).statusCode).toBe(409)
    expect(launch).toHaveBeenCalledTimes(4)
  } finally {
    await f.finish()
    data.remove()
  }
})
