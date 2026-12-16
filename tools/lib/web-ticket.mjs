// bili_ticket：B站 web 端的写操作票据，浏览器每次写请求都会带上。
// 缺失它会让请求明显不像浏览器（2026-11-18 对比脚本与浏览器请求时发现）。
// 生成方式（实测可拿到 156 字符票据）：
//   hexsign = HMAC-SHA256(key="XgwSnGZ1p", msg="ts"+毫秒时间戳)
//   POST /bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket?key_id=ec02&hexsign=..&context[ts]=..&csrf=..
import crypto from 'node:crypto'

const TICKET_KEY = 'XgwSnGZ1p'

export async function getWebTicket(cookie, ua = 'Mozilla/5.0') {
  const ts = Date.now()
  const hexsign = crypto.createHmac('sha256', TICKET_KEY).update('ts' + ts).digest('hex')
  const csrf = (String(cookie || '').match(/bili_jct=([^;]+)/) || [])[1] || ''
  const qs = new URLSearchParams({
    key_id: 'ec02',
    hexsign,
    'context[ts]': String(ts),
    csrf,
  }).toString()
  try {
    const r = await fetch('https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket?' + qs, {
      method: 'POST',
      headers: {
        'user-agent': ua,
        referer: 'https://www.bilibili.com/',
        origin: 'https://www.bilibili.com',
        cookie: String(cookie || ''),
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json, text/plain, */*',
      },
      body: '',
    })
    const j = await r.json()
    return j?.code === 0 && j?.data?.ticket ? String(j.data.ticket) : ''
  } catch {
    return ''
  }
}
