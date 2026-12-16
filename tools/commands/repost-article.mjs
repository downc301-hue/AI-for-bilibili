import { loadCreds } from '../lib/creds.mjs'

// 专栏转发：把专栏发布时自动生成的那条动态转发到自己的动态（等同页面「转发」）
// 用法: --dyn <动态id> [--cv <专栏号>] [--text "..."] [--dry | --go]
//
// 2026-12-16 实测：
//   · 旧接口 dynamic_repost/v1/dynamic_repost/repost 已下线（返回 HTML 404）
//   · 现用接口 x/dynamic/feed/create/dyn，转发必须带 scene=4 + 顶层 web_repost_src.dyn_id_str
//     （从动态详情页 JS 里扒出来的参数结构），正文可以为空。
//   动态 id 来自 space 动态 feed 的 id_str（DYNAMIC_TYPE_ARTICLE 那条）。
const args = new Map()
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i]
  if (a.startsWith('--')) args.set(a.slice(2), process.argv[i + 1]?.startsWith('--') ? true : process.argv[++i] ?? true)
}
const dynId = args.get('dyn') || args.get('dynamic-id')
const cv = args.get('cv')
const text = typeof args.get('text') === 'string' ? args.get('text') : ''
const dry = args.has('dry')
const go = args.has('go')

if (!dynId) { console.error('usage: --dyn <动态id> [--cv <专栏号>] [--text "..."] [--dry | --go]'); process.exit(2) }
if (dry && go) { console.error('pick either --dry or --go'); process.exit(2) }
if (!dry && !go) { console.error('refusing to run without an explicit --dry or --go'); process.exit(2) }

const accountId = args.get('accountId') || args.get('account-id')
const cred = loadCreds({ accountId })
const cookieHeader = `SESSDATA=${cred.sessdata}; bili_jct=${cred.bili_jct}; buvid3=${cred.buvid3}`
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const referer = `https://t.bilibili.com/${dynId}`

const nav = await (await fetch('https://api.bilibili.com/x/web-interface/nav', { headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie: cookieHeader } })).json()
if (nav.code !== 0) { console.error(`cookie invalid: code=${nav.code}`); process.exit(4) }
console.log(`账号: ${nav.data.uname} (mid ${nav.data.mid})`)

const payload = {
  dyn_req: {
    content: { contents: [{ raw_text: text, type: 1, biz_id: '' }] },
    scene: 4,
    meta: { app_meta: { from: 'create.dynamic.web', mobi_app: 'web' } },
  },
  web_repost_src: { dyn_id_str: String(dynId) },
}
console.log(`\nPOST x/dynamic/feed/create/dyn (scene=4 转发)`)
console.log(`  dynamic_id=${dynId}${cv ? ` (cv${cv})` : ''} text="${text}"`)

if (dry) { console.log('[dry] 未发送'); process.exit(0) }

const res = await fetch(`https://api.bilibili.com/x/dynamic/feed/create/dyn?platform=web&csrf=${encodeURIComponent(cred.bili_jct)}`, {
  method: 'POST',
  headers: { 'user-agent': UA, referer, origin: 'https://t.bilibili.com', 'content-type': 'application/json', cookie: cookieHeader },
  body: JSON.stringify(payload),
})
const out = await res.json()
console.log(`  HTTP ${res.status}  code=${out.code}  msg=${out.message ?? ''}`)
if (out.code === 0) {
  const id = out.data?.dyn_id_str || out.data?.dyn_id || '?'
  console.log(`  ✅ 转发成功 新动态=${id}`)
  process.exit(0)
} else {
  const hints = { '-101': 'cookie失效', '-111': 'csrf不对', '4100001': '参数错误（原动态id/scene 不对）' }
  if (hints[String(out.code)]) console.log(`  提示：${hints[String(out.code)]}`)
  process.exit(6)
}
