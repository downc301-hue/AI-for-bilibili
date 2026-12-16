// 扫码登录：给一个账号建立"脚本独占"的网页会话。
// 为什么需要它：主号平时在浏览器里也登着，浏览器会用自己的 refresh_token 轮换 SESSDATA，
// 导致我们复制的副本 2~3 天就被作废。扫码登录后，脚本持有自己的 buvid3/buvid4 与 SESSDATA，
// 和浏览器互不干扰。
//
// 用法：node tools/login/qr-login.mjs --account main [--timeout 300]
import fs from 'node:fs'
import path from 'node:path'
import { PATHS } from '../../src/config.mjs'
import { auditCookieWrite } from '../../src/cookie-audit.mjs'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const ACCOUNTS = path.join(PATHS.dataDir, 'accounts.json')
const CREDS = path.join(PATHS.dataDir, 'credentials.json')
const QR_HTML = path.resolve('login-qr.html')

function arg(name, def) {
  const i = process.argv.indexOf('--' + name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def
}

const accountId = arg('account', 'main')
const timeoutSec = Number(arg('timeout', '300'))
const sleep = ms => new Promise(s => setTimeout(s, ms))

const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'))
const writeJson = (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 2) + '\n')

async function main() {
  const before = readJson(ACCOUNTS)
  const target = (before.accounts || []).find(a => a.id === accountId)
  if (!target) throw new Error(`accounts.json 里没有账号 ${accountId}`)

  // 1) 先拿一套设备指纹（buvid3/buvid4），脚本自己用，不与浏览器共用
  const spi = await (await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
    headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
  })).json()
  const buvid3 = spi?.data?.b_3 || ''
  const buvid4 = spi?.data?.b_4 || ''
  if (!buvid3) throw new Error('获取设备指纹失败：' + JSON.stringify(spi).slice(0, 120))

  const cookie0 = `buvid3=${buvid3}; buvid4=${buvid4}; b_nut=${Math.floor(Date.now() / 1000)}`

  // 2) 申请二维码
  const gen = await (await fetch('https://passport.bilibili.com/x/passport-login/web/qrcode/generate?source=main-fe-header', {
    headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie: cookie0 },
  })).json()
  if (gen.code !== 0 || !gen.data?.url) throw new Error('申请二维码失败：' + JSON.stringify(gen).slice(0, 160))
  const { url: qrUrl, qrcode_key: key } = gen.data

  // 3) 写一个本地页面，把 URL 渲染成二维码，手机扫这个页面就行。
  // 注意：api.qrserver.com 在本机 DNS 解析失败，改用 quickchart.io（实测可达）。
  const qrImg = 'https://quickchart.io/qr?size=380&margin=2&text=' + encodeURIComponent(qrUrl)
  fs.writeFileSync(QR_HTML, `<!doctype html><meta charset="utf-8"><title>B站扫码登录</title>
<body style="font:14px/1.6 system-ui;background:#f6f7f9;display:flex;justify-content:center;padding:40px">
<div style="background:#fff;border-radius:12px;padding:28px 32px;box-shadow:0 4px 24px rgba(0,0,0,.08);text-align:center;max-width:460px">
<h2 style="margin:0 0 6px">用 B站 App 扫码登录</h2>
<p style="color:#666;margin:0 0 18px">账号：${accountId}（${target.label || target.id}）　有效期 ${timeoutSec} 秒</p>
<img src="${qrImg}" style="width:380px;height:380px" alt="二维码">
<p style="color:#999;margin:14px 0 0;word-break:break-all">${qrUrl}</p>
</div></body>`)

  console.log(`[login] 二维码已生成，二维码页面：${QR_HTML}`)
  console.log(`[login] 原始链接：${qrUrl}`)
  console.log(`[login] 目标账号：${accountId}（mid=${target.mid}）　设备指纹 buvid3=${buvid3.slice(0, 8)}…`)
  console.log('[login] 请用 B站 App 扫码 → 手机上点确认，然后等这里输出结果')

  // 4) 轮询扫码状态
  const deadline = Date.now() + timeoutSec * 1000
  let lastMsg = ''
  let scanned = false
  while (Date.now() < deadline) {
    await sleep(2000)
    const r = await fetch(`https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}&source=main-fe-header`, {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie: cookie0 },
    })
    const setCookies = (r.headers.getSetCookie ? r.headers.getSetCookie() : [])
    const j = await r.json().catch(() => ({}))
    const code = j?.data?.code ?? j?.code
    if (code === 86101) {
      if (lastMsg !== 'wait') { console.log('[login] 等待扫码…'); lastMsg = 'wait' }
      continue
    }
    if (code === 86090) {
      if (!scanned) { console.log('[login] 已扫码，请在手机上点「确认登录」'); scanned = true }
      continue
    }
    if (code !== 0) {
      console.log(`[login] 二维码不可用（code=${code} ${j?.data?.message || j?.message || ''}），请重新运行`)
      process.exit(2)
    }
    // 成功：优先用 Set-Cookie，其次解析 data.url 里的查询参数
    const jar = {}
    for (const sc of setCookies) {
      const m = String(sc).match(/^([^=]+)=([^;]*)/)
      if (m) jar[m[1]] = m[2]
    }
    const jump = j?.data?.url || ''
    if (jump) {
      const q = new URLSearchParams(jump.split('?')[1] || '')
      for (const k of ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid']) {
        if (!jar[k] && q.get(k)) jar[k] = q.get(k)
      }
    }
    if (!jar.SESSDATA) {
      console.log('[login] 登录返回里没有 SESSDATA，可能是接口变动，终止')
      process.exit(3)
    }
    await finalize(jar, { buvid3, buvid4, cookie0, before, target })
    return
  }
  console.log(`[login] 超过 ${timeoutSec} 秒未完成，已退出（可重新运行）`)
  process.exit(4)
}

async function finalize(jar, { buvid3, buvid4, before, target }) {
  const sessdata = decodeURIComponent(jar.SESSDATA)
  const biliJct = jar.bili_jct || ''
  const dedeUid = jar.DedeUserID || ''
  const cookie = [
    `SESSDATA=${sessdata}`,
    `bili_jct=${biliJct}`,
    `buvid3=${buvid3}`,
    `buvid4=${buvid4}`,
    dedeUid ? `DedeUserID=${dedeUid}` : '',
  ].filter(Boolean).join('; ')

  const nav = await (await fetch('https://api.bilibili.com/x/web-interface/nav', {
    headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie },
  })).json()
  if (nav.code !== 0 || !nav.data?.isLogin) {
    console.log(`[login] 登录校验失败：code=${nav.code} ${nav.message || ''}`)
    process.exit(5)
  }
  if (String(nav.data.mid) !== String(target.mid)) {
    console.log(`[login] 扫的号不对：期望 mid=${target.mid}，实际 mid=${nav.data.mid}（${nav.data.uname}）`)
    process.exit(6)
  }

  const after = JSON.parse(JSON.stringify(before))
  const a = after.accounts.find(x => x.id === target.id)
  const sessDecoded = (String(sessdata).match(/%2C(\d{10})%2C/) || String(sessdata).match(/,(\d{10}),/) || [])[1]
  a.sessdata = sessdata
  a.bili_jct = biliJct
  a.buvid3 = buvid3
  a.buvid4 = buvid4
  a.dede_user_id = dedeUid || String(nav.data.mid)
  a.mid = String(nav.data.mid)
  a.uname = nav.data.uname
  a.sessionSource = 'qr-login'
  a._lastCookieRefresh = new Date().toISOString()
  if (sessDecoded) a._cookieExpires = new Date(Number(sessDecoded) * 1000).toISOString()
  // 旧的 ac_time_value 属于浏览器那条会话谱系，换成独立会话后必须清掉，避免拿错 token 去刷新
  delete a.ac_time_value

  writeJson(ACCOUNTS, after)
  auditCookieWrite('qr-login', { accountsBefore: before, accountsAfter: after, note: `account=${a.id}` })

  // 如果当前活动账号就是这个号，同步到 credentials.json。
  // 注意：credentials.json 里没有 mid 字段，必须按 activeId 判断，不能只比对 mid。
  let credsNote = '未改动'
  try {
    const activeId = after.activeId || after.defaultId
    const creds = readJson(CREDS)
    if (String(activeId || '') === String(target.id)) {
      const updated = {
        ...creds,
        sessdata: a.sessdata,
        bili_jct: a.bili_jct,
        biliJct: a.bili_jct,
        buvid3: a.buvid3,
        buvid4: a.buvid4,
        dede_user_id: a.dede_user_id,
        mid: a.mid,
        uname: a.uname,
      }
      delete updated.ac_time_value
      writeJson(CREDS, updated)
      auditCookieWrite('qr-login/creds', { credsBefore: creds, credsAfter: updated })
      credsNote = `已同步（activeId=${activeId}）`
    }
  } catch {}

  console.log('[login] ✅ 登录成功')
  console.log(`[login] 账号：${nav.data.uname}（mid=${nav.data.mid}）`)
  console.log(`[login] 会话指纹：sessdata=${sessdata.slice(0, 6)}…　buvid3=${buvid3.slice(0, 8)}…（脚本独占）`)
  if (a._cookieExpires) console.log(`[login] SESSDATA 到期：${new Date(a._cookieExpires).toLocaleString('zh-CN')}`)
  console.log(`[login] credentials.json：${credsNote}`)
  console.log('[login] 已清除旧的 ac_time_value（属于浏览器会话谱系）')
  try { fs.unlinkSync(QR_HTML) } catch {}
}

main().catch(e => { console.log('[login] 失败：' + e.message); process.exit(1) })
