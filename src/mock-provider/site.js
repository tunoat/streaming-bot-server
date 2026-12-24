const main = document.querySelector('main')
let email = ''
const profiles = ['Luna', 'Kai', 'Milo']
function show(stage, n, title, caption, content) {
  main.dataset.stage = stage
  main.innerHTML = '<div class="step">ขั้นตอน ' + n + ' / 6</div><h1>' + title + '</h1><p></p>' + content
  main.querySelector('p').textContent = caption
}
function next(label, id, fn) {
  const button = document.createElement('button')
  button.id = id
  button.textContent = label
  button.onclick = fn
  main.append(button)
}
function success(name) {
  show(
    'success',
    6,
    'พร้อมรับชมแล้ว',
    'ยืนยันบัญชีจำลองสำเร็จ',
    '<h2 id="welcome">ยินดีต้อนรับ ' + name + '</h2><div class="poster">BEYOND THE PEAKS</div>',
  )
}
function choose(index) {
  main.dataset.profile = String(index + 1)
  show('verify-profile', 5, 'ยืนยันโปรไฟล์', 'โปรไฟล์ที่เลือกคือ ' + profiles[index] + ' · บัญชี ' + email, '')
  next('ยืนยันโปรไฟล์จำลอง', 'verify-profile', () => success(profiles[index]))
  next('กลับไปเลือกโปรไฟล์', 'back', select)
}
function select() {
  show('profiles', 4, 'ใครกำลังรับชม', 'เลือกโปรไฟล์สำหรับการทดสอบ', '<div class="people"></div>')
  profiles.forEach((name, index) => {
    const button = document.createElement('button')
    button.id = 'profile-' + (index + 1)
    button.innerHTML = '<b>' + name[0] + '</b>' + name
    button.onclick = () => choose(index)
    main.querySelector('.people').append(button)
  })
}
function verify() {
  show(
    'verify-email',
    3,
    'ยืนยันอีเมลจำลอง',
    'เจ้าหน้าที่ตรวจสอบอีเมล ' + email + ' แล้วกดปุ่มด้านล่าง ไม่มีการส่งอีเมลจริง',
    '',
  )
  next('ยืนยันอีเมลจำลอง', 'verify-email', select)
}
show(
  'email',
  1,
  'เริ่มรับชม',
  'ใช้บัญชีทดสอบเพื่อเข้าสู่ Orbit Play',
  '<form><label for="email">อีเมลตัวอย่าง</label><input id="email" type="email" maxlength="180" required autocomplete="off" placeholder="demo@example.com"><button id="enter">ถัดไป</button></form>',
)
main.querySelector('form').onsubmit = (e) => {
  e.preventDefault()
  const field = document.querySelector('#email')
  email = field.value.toLowerCase()
  if (!/@(?:example\.(?:com|org|net)|[a-z\d.-]+\.invalid)$/.test(email)) {
    field.setCustomValidity('ใช้ demo@example.com หรืออีเมลทดสอบที่ลงท้ายด้วย .invalid')
    field.reportValidity()
    field.oninput = () => field.setCustomValidity('')
    return
  }
  show('continue', 2, 'ตรวจสอบบัญชี', email, '')
  next('ดำเนินการต่อ', 'continue', verify)
}
