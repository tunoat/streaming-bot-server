const $ = (selector) => document.querySelector(selector)
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const icon = (name) => '<i data-lucide="' + name + '"></i>'
const art = (name, color = 'blue') => '<div class="art ' + color + '">' + icon(name) + '</div>'
const icons = () => window.lucide.createIcons()
const date = (ms) =>
  new Date(ms).toLocaleString('th-TH', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
const pages = [
  ['ภาพรวม', 'layout-dashboard', 'ติดตามสถานะเซิร์ฟเวอร์และงานทั้งหมดของคุณ'],
  ['รายการงาน', 'list-checks', 'ดูความคืบหน้าและจัดการคิวงาน'],
  ['จัดการ Browser', 'monitor', 'เลือกอีเมลเพื่อเปิด Chrome หรือบริการที่ต้องการ'],
  ['งานที่รอยืนยัน', 'hand', 'ตรวจสอบขั้นตอนใน Chrome ของแต่ละบัญชี'],
  ['ประวัติการทำงาน', 'history', 'ดูผลลัพธ์และลำดับเหตุการณ์ของแต่ละงาน'],
  ['ตั้งค่า', 'settings', 'ค่าที่ใช้งานอยู่ในเซิร์ฟเวอร์เครื่องนี้'],
]
const states = {
  QUEUED: ['รอคิว', 'gray'],
  STARTING_BROWSER: ['กำลังเปิด Chrome', 'blue'],
  RUNNING: ['กำลังทำงาน', 'blue'],
  WAITING_FOR_STAFF: ['รอยืนยัน', 'orange'],
  VERIFYING: ['กำลังตรวจสอบ', 'purple'],
  COMPLETED: ['สำเร็จ', 'green'],
  FAILED: ['ล้มเหลว', 'red'],
  CANCELLED: ['ยกเลิก', 'gray'],
  RECOVERY_REQUIRED: ['ต้องกู้คืน', 'red'],
}
const errors = {
  UNAUTHORIZED: 'กรุณาตรวจสอบรหัสผ่านเจ้าหน้าที่',
  NETFLIX_PROFILE_EXISTS: 'มีรหัสอ้างอิงหรืออีเมลนี้แล้ว ไปที่จัดการ Browser แล้วเลือกเปิดบัญชีเดิม',
  STAFF_HANDOFF: 'รับงานและยืนยันผ่านเว็บ SaaS โปรดรีเฟรชเพื่อดูสถานะ',
  SAVED_PROFILE_MISSING: 'ไม่พบโปรไฟล์เดิม กรุณารีเฟรชรายการและตรวจบัญชีที่ผูกไว้',
  DESKTOP_BUSY: 'มีผู้รับงานยืนยันอยู่ กรุณารอให้จบงานก่อนเปิดโปรไฟล์',
  PROFILE_NOT_FOUND: 'ไม่พบบัญชีนี้ในร้านของคุณ',
  ACCOUNT_BUSY: 'บัญชีหรืออีเมลนี้มีงานที่ยังไม่สิ้นสุด',
  BROWSER_LIMIT: 'Chrome ทำงานครบจำนวนแล้ว ปิดหน้าต่างทดสอบหรือรองานเดิมเสร็จ',
  PROFILE_IN_USE: 'โปรไฟล์ Chrome ถูกใช้งานอยู่',
  VERIFICATION_REQUIRED: 'กรุณายืนยันขั้นตอนให้ถูกต้องใน Chrome ก่อนกดทำต่อ',
  CHROME_NOT_FOUND: 'ไม่พบ Google Chrome กรุณาตรวจสอบ CHROME_PATH',
  VALIDATION_ERROR: 'ตรวจอีเมลและรหัสอ้างอิง ใช้ตัวอักษร ตัวเลข จุด ขีดกลาง หรือขีดล่าง',
  OPERATION_BUSY: 'กำลังประมวลผล กรุณาลองอีกครั้ง',
  RATE_LIMITED: 'เรียกใช้งานบ่อยเกินไป กรุณารอสักครู่',
  INVALID_STATE: 'สถานะงานเปลี่ยนแล้ว กรุณาตรวจสอบอีกครั้ง',
  CHROME_LAUNCH_FAILED: 'เปิด Chrome ไม่สำเร็จ กรุณาตรวจสอบการติดตั้ง',
}
const initialTab = () => (location.hash === '#browsers' ? 2 : 0)
let tab = initialTab(),
  offset = 0,
  status,
  jobs = [],
  manualProfiles = [],
  savedProfiles = [],
  savedSelection = null,
  desktopBusy = false,
  launchingProfile = false,
  delegated = false,
  localStaff = false,
  claimedId = null,
  total = 0,
  socket,
  noticeTimer,
  syncTimer,
  current,
  version = 0
const limit = 20
function toast(message, error = false) {
  const node = $('#notice')
  node.textContent = message
  node.classList.toggle('error', error)
  node.showPopover()
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => node.hidePopover(), 4900)
}
function signIn() {
  socket?.disconnect()
  socket = null
  status = null
  manualProfiles = []
  savedProfiles = []
  savedSelection = null
  desktopBusy = false
  $('#content').replaceChildren()
  $('#confirmManualForm').reset()
  $('#manualEmailForm').reset()
  $('#bindForm').reset()
  current = null
  version++
  $('#auth').hidden = false
  $('#shell').hidden = true
  document.querySelectorAll('dialog[open]').forEach((dialog) => dialog.close())
  document.body.classList.remove('open')
  icons()
}
async function api(path, body) {
  const response = await fetch(
    path,
    body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {},
  )
  if (response.status === 401 && path !== '/session') {
    signIn()
    throw Error('เข้าสู่ระบบเพื่อใช้งาน')
  }
  const data = await response.json()
  if (!response.ok) throw Error(errors[data.error?.code] ?? data.error?.code ?? 'เซิร์ฟเวอร์ไม่ตอบสนอง')
  return data
}
async function perform(button, fn) {
  if (button?.disabled) return
  if (button) button.disabled = true
  try {
    await fn()
  } catch (e) {
    toast(e.message === 'Failed to fetch' ? 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้' : e.message, true)
  } finally {
    if (button) button.disabled = false
  }
}
function connected(on) {
  $('#socketState').textContent = on ? 'เชื่อมต่อแล้ว' : 'กำลังเชื่อมต่อใหม่'
  const badge = $('#online')
  if (badge) {
    badge.className = 'dot ' + (on ? 'green' : 'orange')
    badge.textContent = on ? 'ออนไลน์' : 'กำลังเชื่อมต่อ'
  }
}
function schedule() {
  clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    if (socket) void perform(null, refresh)
  }, 90)
}
function connect() {
  if (socket) return
  socket = window.io({ transports: ['websocket', 'polling'], reconnection: true })
  socket.on('connect', () => {
    connected(true)
    schedule()
  })
  socket.on('disconnect', () => connected(false))
  socket.on('connect_error', (e) => {
    if (e.message === 'UNAUTHORIZED') signIn()
  })
  socket.onAny((event, job) => {
    if (event === 'bot.heartbeat') return
    if (event.startsWith('job.') && job.step && job.status !== 'WAITING_FOR_STAFF') {
      const live = $('#liveStep')
      if (live) live.textContent = job.step
    }
    if (event === 'job.waiting_for_staff') toast(job.email + ' · ' + job.step)
    if (event === 'job.completed') toast('ผูกบัญชีสำเร็จ · ' + job.email)
    if (event === 'job.failed' || job.status === 'RECOVERY_REQUIRED') toast(job.step, true)
    if (event === 'browser.closed' && job.unexpected) toast('Chrome ปิดโดยไม่คาดคิด', true)
    schedule()
  })
}
const tag = (j) =>
  '<span class="tag ' +
  states[j.status][1] +
  '">' +
  (j.stalled ? 'รอเกินกำหนด' : states[j.status][0]) +
  '</span>'
const btn = (cmd, label, cls = '', id = '') =>
  '<button class="' + cls + '" data-action="' + cmd + '" data-id="' + id + '">' + label + '</button>'
const empty = (title, text, name = 'inbox') =>
  '<div class="empty">' + art(name) + '<h3>' + title + '</h3><p>' + text + '</p></div>'
function overview() {
  const c = status.counts
  const metrics = [
    ['chrome', 'blue', 'Chrome ที่บอทควบคุม', status.browsers.length],
    ['activity', 'cyan', 'งานที่กำลังดำเนินการ', c.RUNNING + c.VERIFYING + c.STARTING_BROWSER],
    ['layers', 'purple', 'งานที่รอคิว', c.QUEUED],
    [
      'clock-3',
      'orange',
      'งานที่รอการยืนยัน',
      c.WAITING_FOR_STAFF +
        c.RECOVERY_REQUIRED +
        manualProfiles.filter((p) => p.status === 'PENDING').length,
    ],
    ['circle-check', 'green', 'งานสำเร็จ', c.COMPLETED],
    ['circle-x', 'red', 'งานล้มเหลว', c.FAILED],
  ]
  return (
    '<section class="panel status">' +
    art('server', 'green') +
    '<div><div class="line"><h3>สถานะ Bot Server</h3><span class="dot" id="online"></span></div><p>' +
    esc(status.botName) +
    ' · ' +
    (status.chromeInstalled ? 'Google Chrome พร้อมใช้งาน' : 'ไม่พบ Google Chrome') +
    '</p></div>' +
    '<div class="tools">' +
    btn('ping', icon('radio') + 'ทดสอบการเชื่อมต่อ') +
    btn('refresh', icon('refresh-cw') + 'รีเฟรชสถานะ') +
    '</div></section>' +
    '<p id="liveStep" role="status" aria-live="polite">' +
    esc(
      status.active.find((j) => ['RUNNING', 'STARTING_BROWSER', 'VERIFYING'].includes(j.status))?.step,
    ) +
    '</p><div class="grid">' +
    metrics
      .map(
        ([name, color, title, num]) =>
          '<article class="metric panel">' +
          art(name, color) +
          '<div><p>' +
          title +
          '</p><strong>' +
          num +
          '</strong></div></article>',
      )
      .join('') +
    '</div>'
  )
}
function controls(j) {
  const id = j.jobId
  const wait = ['WAITING_FOR_STAFF', 'RECOVERY_REQUIRED'].includes(j.status)
  const restart = needsRestart(j)
  return (
    '<div class="actions">' +
    (wait && !restart && !j.acknowledgedAt ? btn('assist', 'รับงาน', 'mini', id) : '') +
    (wait ? btn('resume', restart ? 'เริ่มใหม่' : 'ทำต่อ', 'primary mini', id) : '') +
    (!['COMPLETED', 'FAILED', 'CANCELLED'].includes(j.status)
      ? btn('cancel', 'ยกเลิกงาน', 'mini danger', id)
      : '') +
    '</div>'
  )
}
function needsRestart(j) {
  return j.status === 'RECOVERY_REQUIRED' && j.error !== 'OPERATOR_OFFLINE'
}
function prompts(list) {
  return list
    .map(
      (j) =>
        '<article class="prompt"><div class="row"><h3>' +
        esc(j.email) +
        '</h3>' +
        tag(j) +
        '</div><p>' +
        esc(j.step) +
        (j.stalled ? ' · ' + (j.checkpoint === 'EMAIL' ? 'ยืนยันอีเมล' : 'ยืนยันโปรไฟล์') : '') +
        '</p>' +
        controls(j) +
        '</article>',
    )
    .join('')
}
function table() {
  const recent = tab === 0
  const list = recent ? jobs.slice(0, 5) : jobs
  const body = list
    .map(
      (j) =>
        '<tr><td><div class="cell">' +
        art('link-2') +
        '<div><b>' +
        esc(j.reference ?? j.email) +
        '</b><small>' +
        esc(j.reference ? j.email : 'MOCK') +
        '</small></div></div></td>' +
        '<td>' +
        tag(j) +
        '</td><td><progress max="100" value="' +
        j.progress +
        '"></progress>' +
        j.progress +
        '%</td><td>' +
        date(j.createdAt) +
        '</td>' +
        '<td>' +
        btn('detail', 'รายละเอียด' + icon('chevron-right'), 'flat', j.jobId) +
        '</td></tr>',
    )
    .join('')
  return (
    '<section class="panel"><div class="row"><h2>' +
    (recent ? 'งานล่าสุด' : pages[tab][0] + ' (' + total + ')') +
    '</h2>' +
    (recent ? btn('all', 'ดูทั้งหมด' + icon('arrow-right'), 'flat') : '') +
    '</div><div class="table"><table><thead><tr><th>บัญชี / อีเมล</th><th>สถานะ</th><th>ความคืบหน้า</th><th>เวลาสร้าง</th><th>จัดการ</th></tr></thead><tbody>' +
    body +
    '</tbody></table></div>' +
    (body ? '' : empty('ยังไม่มีรายการงาน', 'กด “Bind Account ด้วยบอท” เพื่อเริ่มงานแรก', 'clipboard-list')) +
    (!recent && total > limit
      ? '<div class="row">' +
        (offset ? btn('prev', 'ก่อนหน้า') : '') +
        '<small>หน้า ' +
        (offset / limit + 1) +
        '</small>' +
        (offset + limit < total ? btn('next', 'ถัดไป') : '') +
        '</div>'
      : '') +
    '</section>'
  )
}
const profileActions = {
  gmail: ['Gmail', 'mail'],
  netflix: ['Netflix', 'tv'],
  chrome: ['Chrome', 'chrome'],
  disney: ['Disney+', 'clapperboard'],
}
function savedBrowserPanel() {
  if (!localStaff) return ''
  const heading =
    '<div class="row"><div class="line">' +
    art('chrome') +
    '<div><h2>Chrome ที่ผูกกับอีเมล</h2><p>ทุกปุ่มเปิดหน้าต่างใหม่ในโปรไฟล์ของอีเมลที่เลือก</p></div></div>' +
    btn('refresh', icon('refresh-cw') + 'รีเฟรชรายการ', 'flat') +
    '</div>'
  if (!savedProfiles.length)
    return (
      '<section class="panel saved-chrome">' +
      heading +
      '<p class="pad">ยังไม่มี Chrome ที่ผูกกับอีเมลของร้าน เมื่อผูกอีเมลแล้วให้รีเฟรชรายการ</p></section>'
    )
  const selected = savedProfiles.find((p) => p.id === savedSelection)
  const options = savedProfiles
    .map(
      (p) =>
        '<option value="' +
        p.id +
        '"' +
        (p.id === savedSelection ? ' selected' : '') +
        '>' +
        esc(p.email) +
        '</option>',
    )
    .join('')
  const disabled = !selected || desktopBusy || !status.chromeInstalled || launchingProfile
  const buttons = Object.entries(profileActions)
    .map(
      ([dest, [name, symbol]]) =>
        '<button data-action="open-profile" data-id="' +
        dest +
        '" class="' +
        (dest === 'chrome' ? 'primary' : '') +
        '"' +
        (disabled ? ' disabled' : '') +
        '>' +
        icon(symbol) +
        'เปิด ' +
        name +
        '</button>',
    )
    .join('')
  return (
    '<section class="panel saved-chrome">' +
    heading +
    '<div class="saved-controls"><label for="savedProfile">เลือกอีเมล (' +
    savedProfiles.length +
    ')</label>' +
    '<select id="savedProfile" title="' +
    esc(selected?.email) +
    '">' +
    (selected ? '' : '<option value="" selected disabled>เลือกอีเมลอีกครั้ง</option>') +
    options +
    '</select><div class="actions">' +
    buttons +
    '</div>' +
    (desktopBusy
      ? '<p role="status">มีผู้รับงานยืนยันอยู่ กรุณารอให้จบงานก่อนเปิดโปรไฟล์</p>'
      : !status.chromeInstalled
        ? '<p role="status">ไม่พบ Google Chrome บนเครื่องบอท</p>'
        : '') +
    '</div></section>'
  )
}
function updateProfileActions() {
  const selector = $('#savedProfile')
  if (!selector) return
  selector.disabled = launchingProfile
  document.querySelectorAll('[data-action="open-profile"]').forEach((button) => {
    button.disabled = !selector.value || launchingProfile || desktopBusy || !status.chromeInstalled
  })
}
document.addEventListener('change', (event) => {
  if (event.target.id !== 'savedProfile') return
  savedSelection = event.target.value
  event.target.title = event.target.selectedOptions[0].text
  updateProfileActions()
})
async function openSavedProfile(destination) {
  const profile = savedProfiles.find((p) => p.id === $('#savedProfile')?.value)
  if (!profile || launchingProfile || desktopBusy) return
  launchingProfile = true
  updateProfileActions()
  try {
    await api('/browsers/profiles/' + profile.id + '/open', {
      requestId: crypto.randomUUID(),
      destination,
    })
    toast('ส่งคำสั่งเปิด ' + profileActions[destination][0] + ' แล้ว · ' + profile.email)
  } finally {
    launchingProfile = false
    if (tab === 2 && status) updateProfileActions()
  }
}
function browserPanel() {
  return (
    '<section class="panel"><div class="row"><h2>Chrome ที่บอทควบคุม</h2><span class="tag blue">' +
    status.browsers.length +
    ' หน้าต่าง</span></div>' +
    (status.browsers
      .map(
        (b) =>
          '<div class="row item"><div><h3>' +
          (b.test ? 'หน้าต่างทดสอบ' : 'บัญชี ' + b.accountId) +
          '</h3><p>' +
          b.status +
          ' · ' +
          date(b.openedAt) +
          '</p></div>' +
          (b.test
            ? btn('closeTest', 'ปิด Chrome ทดสอบ', 'danger')
            : btn('detail', 'รายละเอียดงาน', '', b.jobId)) +
          '</div>',
      )
      .join('') || empty('ไม่มีหน้าต่างที่เปิดอยู่', 'กด “ทดสอบเปิด Chrome” เพื่อเปิดเว็บจำลอง', 'monitor')) +
    '</section>'
  )
}
function settings() {
  return (
    '<section class="panel pad"><h2>การตั้งค่าเซิร์ฟเวอร์</h2><p>แก้ไขไฟล์ .env แล้วเริ่มเซิร์ฟเวอร์ใหม่เพื่อเปลี่ยนค่า</p>' +
    [
      ['ชื่อบอท', status.botName],
      ['รหัสร้านค้า', status.storeId],
      ['ผู้ให้บริการ', 'Netflix (เข้าสู่ระบบเอง) / MOCK (อัตโนมัติ)'],
      ['Chrome', status.headless ? 'ทำงานเบื้องหลัง' : 'แสดงหน้าต่าง'],
      ['จำนวนงานพร้อมกัน', status.maxConcurrentJobs],
      ['แจ้งเตือนงานค้าง', status.staffStallMs / 1000 + ' วินาที'],
      ['ขาดการเชื่อมต่อก่อนกู้คืน', status.graceMs / 1000 + ' วินาที'],
      ['เวลาสูงสุดต่องาน', status.timeoutMs / 1000 + ' วินาที'],
    ]
      .map(([k, v]) => '<div class="row fact"><span>' + k + '</span><b>' + esc(v) + '</b></div>')
      .join('') +
    '</section>'
  )
}
function render() {
  const waits = status.active.filter((j) =>
    ['WAITING_FOR_STAFF', 'RECOVERY_REQUIRED'].includes(j.status),
  )
  const manualPending = manualProfiles.filter((p) => p.status === 'PENDING')
  const waiting = waits.length + manualPending.length
  $('#nav').innerHTML = pages
    .map(([name, symbol], index) =>
      btn(
        'nav',
        icon(symbol) + name + (index === 3 && waiting ? '<span>' + waiting + '</span>' : ''),
        index === tab ? 'active' : '',
        index,
      ),
    )
    .join('')
  $('#bot').textContent = status.botName
  $('#title').textContent = $('#crumb').textContent = pages[tab][0]
  $('#subtitle').textContent = pages[tab][2]
  const testing = status.browsers.some((b) => b.test)
  $('#test').innerHTML = testing ? icon('x') + 'ปิด Chrome ทดสอบ' : icon('chrome') + 'ทดสอบเปิด Chrome'
  $('#content').innerHTML =
    tab === 0
      ? prompts(waits) + netflixPanel(manualPending) + overview() + table()
      : tab === 2
        ? savedBrowserPanel() + netflixPanel(manualProfiles) + browserPanel()
        : tab === 3
          ? netflixPanel(manualPending) + prompts(waits) ||
            '<section class="panel">' +
              empty('ไม่มีงานที่รอยืนยัน', 'เมื่อถึงขั้นตอนที่ต้องยืนยัน งานจะแสดงที่นี่', 'circle-check') +
              '</section>'
          : tab === 5
            ? settings()
            : table()
  connected(!!socket?.connected)
  icons()
}
async function refresh() {
  const v = ++version
  const [server, list, manual, saved] = await Promise.all([
    api('/status'),
    api('/jobs?limit=' + limit + '&offset=' + offset),
    api('/manual/netflix'),
    tab === 2 ? api('/browsers/profiles') : null,
  ])
  if (v !== version) return
  status = server
  jobs = list.jobs
  manualProfiles = manual.profiles
  savedProfiles = saved?.profiles ?? []
  desktopBusy = !!saved?.busy
  // Do not silently switch accounts when the selected link disappears.
  if (saved && savedSelection === null) savedSelection = savedProfiles[0]?.id ?? null
  delegated = !!manual.delegated
  localStaff = manual.mode === 'local'
  claimedId = manual.claimedId
  total = list.total
  $('#auth').hidden = true
  $('#shell').hidden = false
  connect()
  render()
  if (current && $('#detail').open) await details(current)
}
async function details(id) {
  current = id
  const j = await api('/jobs/' + id)
  if (current !== id) return
  $('#timeline').innerHTML =
    '<h3>' +
    esc(j.email) +
    '</h3><small>' +
    id +
    '</small><div class="row fact">' +
    tag(j) +
    '<b>' +
    j.progress +
    '%</b></div><p>' +
    esc(j.step) +
    '</p>' +
    (j.error ? '<code>' + esc(j.error) + '</code>' : '') +
    controls(j) +
    '<ol class="timeline">' +
    j.history
      .map((h) => '<li>' + esc(h.step) + '<small>' + date(h.at) + ' · ' + h.progress + '%</small></li>')
      .join('') +
    '</ol>'
  if (!$('#detail').open) $('#detail').showModal()
}
async function go(index) {
  tab = index
  if (index === 2 || location.hash === '#browsers')
    history.replaceState(
      null,
      '',
      location.pathname + location.search + (index === 2 ? '#browsers' : ''),
    )
  offset = 0
  document.body.classList.remove('open')
  window.scrollTo(0, 0)
  await refresh()
}
async function testBrowser(close) {
  await api('/browsers/test/' + (close ? 'close' : 'open'), { requestId: crypto.randomUUID() })
  toast(close ? 'ปิด Chrome ทดสอบแล้ว' : 'เปิด Chrome และเว็บจำลองสำเร็จ')
  await refresh()
}
document.addEventListener('click', (event) => {
  const button = event.target.closest('button')
  if (!button) return
  if (button.hasAttribute('data-close')) {
    button.closest('dialog').close()
    return
  }
  const { action, id } = button.dataset
  if (!action) return
  void perform(button, async () => {
    if (action.startsWith('nf-')) return manualAction(action, id)
    if (action === 'nav') return go(Number(id))
    if (action === 'open-profile') return openSavedProfile(id)
    if (action === 'all') return go(1)
    if (action === 'detail') return details(id)
    if (action === 'closeTest') return testBrowser(true)
    if (action === 'ping') {
      const start = performance.now()
      await api('/health')
      await api('/status')
      return toast('เชื่อมต่อสำเร็จ · ' + Math.round(performance.now() - start) + ' ms')
    }
    if (action === 'refresh') {
      await refresh()
      return toast('อัปเดตสถานะแล้ว')
    }
    if (action === 'prev' || action === 'next') {
      offset += action === 'next' ? limit : -limit
      return refresh()
    }
    const job = await api('/jobs/' + id)
    const confirmClosed = needsRestart(job)
    if (
      confirmClosed &&
      !confirm(
        'ตรวจสอบว่า Chrome เดิมของบัญชีนี้ปิดแล้ว ยืนยันเพื่อ' +
          (action === 'cancel' ? 'ยกเลิกงานและปลดล็อก' : 'เริ่มงานใหม่') +
          '?',
      )
    )
      return
    if (
      !confirmClosed &&
      action === 'cancel' &&
      !confirm('ยกเลิกงานของ ' + job.email + ' และปิด Chrome ของงานนี้?')
    )
      return
    await api('/jobs/' + id + '/' + action, { requestId: crypto.randomUUID(), confirmClosed })
    toast(
      action === 'cancel'
        ? 'ยกเลิกงานแล้ว'
        : action === 'assist'
          ? 'รับงานแล้ว ยืนยันใน Chrome แล้วกดทำต่อ'
          : 'ดำเนินงานต่อแล้ว',
    )
    await refresh()
  })
})
$('#signin').onsubmit = (e) => {
  e.preventDefault()
  void perform(e.submitter, async () => {
    await api('/session', { password: e.target.elements.password.value })
    e.target.reset()
    await go(initialTab())
  })
}
$('#logout').onclick = () =>
  perform(null, async () => {
    await api('/session/logout', {})
    signIn()
  })
$('#menu').onclick = () => document.body.classList.toggle('open')
$('#shade').onclick = () => document.body.classList.remove('open')

const profileForm = $('#bindForm')
function updateProvider() {
  const real = $('#provider').value === 'NETFLIX'
  let index = 1
  while (
    manualProfiles.some((p) => p.reference.toLowerCase() === 'netflix-' + String(index).padStart(2, '0'))
  )
    index++
  profileForm.elements.reference.value = real ? 'Netflix-' + String(index).padStart(2, '0') : 'demo-01'
  $('#providerHint').textContent =
    real && delegated
      ? localStaff
        ? 'เจ้าของร้านหรือสตาฟรับงานได้ใน “บัญชีสตรีมมิง” → “งานที่ส่งมาจากบอท” บนเว็บ SaaS'
        : 'สตาฟรับงานได้ใน “บัญชีสตรีมมิง” → “งานที่ส่งมาจากบอท” แล้วเปิด Netflix ผ่าน Remote Desktop'
      : real
        ? 'เปิด www.netflix.com ใน Chrome แยกบัญชี กรอกรหัสผ่านและยืนยันตัวตนที่ Netflix โดยตรง'
        : 'ทดสอบกับ Orbit Play ในเครื่องด้วยอีเมลตัวอย่างเท่านั้น'
  $('#emailTitle').textContent = real ? 'อีเมลบัญชี (ไม่บังคับ)' : 'อีเมลทดสอบ'
  $('#bindEmail').required = !real
  $('#bindEmail').maxLength = real ? 254 : 180
  $('#bindEmail').value = real ? '' : 'demo@example.com'
  $('#bindEmail').placeholder = real ? 'กรอกที่ Netflix โดยตรงได้' : 'demo@example.com'
  $('#emailHelp').textContent = real
    ? 'ถ้าระบุอีเมล ระบบจะเก็บไว้ในเครื่องและกรอกให้เฉพาะช่องว่างในหน้าเข้าสู่ระบบ Netflix โดยไม่กดส่ง'
    : 'ใช้ demo@example.com หรืออีเมลทดสอบที่ลงท้ายด้วย .invalid'
  $('#copyEmail').hidden = !real
  $('#start').innerHTML =
    real && delegated
      ? icon('send') + (localStaff ? 'ส่งงานยืนยันบัญชี' : 'ส่งให้สตาฟ')
      : real
        ? icon('external-link') + 'เปิด Netflix'
        : icon('play') + 'เริ่มงาน'
  icons()
}
$('#provider').onchange = updateProvider
$('#bind').onclick = () => {
  $('#provider').value = 'NETFLIX'
  updateProvider()
  $('#formDialog').showModal()
}
$('#copyEmail').onclick = (e) =>
  perform(e.currentTarget, async () => {
    const field = $('#bindEmail')
    if (!field.value.trim() || !field.reportValidity()) {
      field.focus()
      return
    }
    try {
      await navigator.clipboard.writeText(field.value.trim())
      toast('คัดลอกอีเมลแล้ว')
    } catch {
      field.select()
      toast('กด Ctrl+C เพื่อคัดลอกอีเมล')
    }
  })
function netflixPanel(profiles) {
  if (!profiles.length) return ''
  const list = profiles
    .map((p) => {
      const id = p.accountId,
        pending = p.status === 'PENDING',
        confirmed = p.status === 'CONFIRMED'
      const badge = confirmed
        ? '<span class="tag green">เจ้าหน้าที่ยืนยันแล้ว</span>'
        : pending
          ? delegated
            ? '<span class="tag orange">' + (claimedId === id ? 'มีผู้รับงานแล้ว' : 'รอรับงาน') + '</span>'
            : '<span class="tag orange">รอยืนยันจากคุณ</span>'
          : '<span class="tag gray">ยกเลิกแล้ว</span>'
      const note = pending
        ? delegated
          ? 'รับงานและยืนยันผ่านเว็บ SaaS'
          : 'เข้าสู่ระบบในหน้าต่าง Netflix แล้วกลับมากดยืนยันที่นี่'
        : confirmed
          ? 'ยืนยันโดยเจ้าหน้าที่เมื่อ ' + date(p.confirmedAt)
          : 'การยกเลิกในระบบนี้จะไม่ออกจากระบบ Netflix'
      return (
        '<div class="row item netflix-row"><div><div class="line"><h3>' +
        esc(p.reference) +
        '</h3>' +
        badge +
        '</div>' +
        (p.email ? '<p>' + esc(p.email) + '</p>' : '') +
        '<small>' +
        note +
        '</small></div><div class="actions">' +
        (pending && !delegated ? btn('nf-confirm', 'เข้าสู่ระบบแล้ว', 'primary mini', id) : '') +
        (delegated
          ? ''
          : btn(
              'nf-reopen',
              icon('external-link') + (confirmed ? 'เปิด Netflix' : 'เปิดอีกครั้ง'),
              'mini',
              id,
            )) +
        (pending && claimedId !== id
          ? btn('nf-email', p.email ? 'แก้ไขอีเมล' : 'ตั้งอีเมลอัตโนมัติ', 'mini', id)
          : '') +
        (pending && !delegated ? btn('nf-cancel', 'ยกเลิก', 'danger mini', id) : '') +
        '</div></div>'
      )
    })
    .join('')
  return (
    '<section class="panel netflix"><div class="row"><div class="line">' +
    art('tv', 'red') +
    '<div><h2>บัญชี Netflix</h2><p>เข้าสู่ระบบด้วยตนเอง · โปรไฟล์ Chrome แยกตามบัญชี</p></div></div></div>' +
    list +
    '</section>'
  )
}
function showFillResult(state) {
  const messages = {
    FILLED: 'กรอกอีเมลแล้ว ตรวจสอบใน Chrome แล้วกดดำเนินการต่อเอง',
    ALREADY_FILLED: 'ช่องอีเมลใน Netflix ตรงกับบัญชีนี้แล้ว',
    OCCUPIED: 'ช่องอีเมลมีข้อมูลอยู่แล้ว ระบบไม่ได้แก้ไข โปรดตรวจสอบใน Chrome',
    SKIPPED: 'ไม่พบช่องอีเมลที่ยืนยันได้ กรุณากรอกเองใน Netflix',
    UNVERIFIED: 'ตรวจผลการกรอกไม่ได้ โปรดตรวจสอบอีเมลใน Chrome',
    NOT_REQUESTED: 'ส่งคำสั่งเปิด Netflix ใน Chrome แล้ว',
  }
  toast(messages[state] ?? messages.NOT_REQUESTED)
}
$('#manualEmailForm').onsubmit = (e) => {
  e.preventDefault()
  const form = e.target
  void perform(e.submitter, async () => {
    const email = form.elements.email.value.trim()
    await api('/manual/netflix/' + form.dataset.account + '/email', {
      requestId: crypto.randomUUID(),
      email: email || null,
    })
    $('#manualEmail').close()
    form.reset()
    toast(
      email
        ? delegated
          ? 'บันทึกแล้ว บอทจะกรอกอีเมลเมื่อผู้รับงานเปิด Netflix'
          : 'บันทึกแล้ว กด “เปิดอีกครั้ง” เพื่อกรอกอีเมล'
        : 'ปิดการกรอกอีเมลอัตโนมัติแล้ว',
    )
    await refresh()
  })
}
async function manualAction(action, id) {
  const profile = manualProfiles.find((p) => p.accountId === id)
  if (!profile) return refresh()
  if (action === 'nf-email') {
    const form = $('#manualEmailForm')
    form.dataset.account = id
    form.elements.email.value = profile.email ?? ''
    $('#manualEmailName').textContent = profile.reference
    $('#manualEmail').showModal()
    return
  }
  if (action === 'nf-confirm') {
    const form = $('#confirmManualForm')
    form.dataset.account = id
    form.elements.email.value = profile.email ?? ''
    $('#confirmReference').textContent = 'บัญชี ' + profile.reference
    $('#confirmManual').showModal()
    return
  }
  const cancel = action === 'nf-cancel'
  if (
    cancel &&
    !confirm(
      'ยกเลิกการผูกบัญชีนี้ในแดชบอร์ด? โปรไฟล์ Chrome จะยังอยู่ หากต้องการออกจาก Netflix ให้ทำในหน้าต่าง Netflix โดยตรง',
    )
  )
    return
  const response = await api('/manual/netflix/' + id + (cancel ? '/cancel' : '/reopen'), {
    requestId: crypto.randomUUID(),
  })
  if (cancel) toast('ยกเลิกการผูกบัญชีแล้ว')
  else showFillResult(response.emailFill)
  await refresh()
}
$('#confirmManualForm').onsubmit = (e) => {
  e.preventDefault()
  void perform(e.submitter, async () => {
    const form = e.target
    const email = form.elements.email.value.trim()
    await api('/manual/netflix/' + form.dataset.account + '/confirm', {
      requestId: crypto.randomUUID(),
      confirmed: true,
      ...(email ? { email } : {}),
    })
    form.reset()
    $('#confirmManual').close()
    toast('บันทึกการยืนยันของคุณแล้ว')
    await go(2)
  })
}

$('#detail').onclose = () => {
  current = null
}
$('#test').onclick = (e) =>
  perform(e.currentTarget, () => testBrowser(status.browsers.some((b) => b.test)))
async function accountId(reference) {
  const bytes = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(status.storeId + '/' + reference.toLowerCase()),
    ),
  )
  bytes[6] = (bytes[6] & 15) | 80
  bytes[8] = (bytes[8] & 63) | 128
  return [
    bytes.slice(0, 4),
    bytes.slice(4, 6),
    bytes.slice(6, 8),
    bytes.slice(8, 10),
    bytes.slice(10, 16),
  ]
    .map((part) => Array.from(part, (n) => n.toString(16).padStart(2, '0')).join(''))
    .join('-')
}
$('#bindForm').onsubmit = (e) => {
  e.preventDefault()
  void perform(e.submitter, async () => {
    const values = Object.fromEntries(new FormData(e.target))
    const reference = values.reference.trim()
    if (values.provider === 'NETFLIX') {
      const email = values.email.trim()
      const response = await api('/manual/netflix/open', {
        reference,
        requestId: crypto.randomUUID(),
        ...(email ? { email } : {}),
      })
      $('#formDialog').close()
      profileForm.reset()
      if (response.delegated) toast('ส่งงานยืนยันไปยังเว็บ SaaS แล้ว')
      else showFillResult(response.emailFill)
      return go(0)
    }
    const payload = {
      ...values,
      reference,
      accountId: await accountId(reference),
      storeId: status.storeId,
      requestId: crypto.randomUUID(),
    }
    await api('/bindAccount', payload)
    $('#formDialog').close()
    toast('เพิ่มงานเข้าคิวแล้ว')
    await go(0)
  })
}
refresh().catch(() => signIn())
