import { loadCreds } from '../lib/creds.mjs'

// 专栏（图文）收藏：POST /x/article/favorites/add
// 用法: --cv <专栏号> [--dry | --go]
// 注意：视频收藏走 x/v3/fav/resource/deal（fav.mjs）；专栏收藏是独立接口，
// 用 resource/deal + type=12 会被静默忽略（返回 code 0 但 success_num=0）。
const args = new Map()
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i]
  if (a.startsWith('--')) args.set(a.slice(2), process.argv[i + 1]?.startsWith('--') ? true : process.argv[++i] ?? true)
}
const cv = args.get('cv')
const dry = args.has('dry')
const go = args.has('go')

if (!cv) { console.error('usage: --cv <专栏号> [--dry | --go]'); process.exit(2) }
if (dry && go) { console.error('pick either --dry or --go'); process.exit(2) }
if (!dry && !go) { console.error('refusing to run without an explicit --dry or --go'); process.exit(2) }

const accountId = args.get('accountId') || args.get('account-id')
const cred = loadCreds({ accountId })
const cookieHeader = `SESSDATA=${cred.sessdata}; bili_jct=${cred.bili_jct}; buvid3=${cred.buvid3}`
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const referer = `https://www.bilibili.com/read/cv${cv}/`

const nav = await (await fetch('https://api.bilibili.com/x/web-interface/nav', { headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie: cookieHeader } })).json()
if (nav.code !== 0) { console.error(`cookie invalid: code=${nav.code}`); process.exit(4) }
console.log(`账号: ${nav.data.uname} (mid ${nav.data.mid})`)

const body = `id=${cv}&csrf=${encodeURIComponent(cred.bili_jct)}`
console.log(`\nPOST x/article/favorites/add`)
console.log(`  cv=${cv}`)

if (dry) { console.log('[dry] 未发送'); process.exit(0) }

const res = await fetch('https://api.bilibili.com/x/article/favorites/add', {
  method: 'POST',
  headers: { 'user-agent': UA, referer, origin: 'https://www.bilibili.com', 'content-type': 'application/x-www-form-urlencoded', cookie: cookieHeader },
  body,
})
const out = await res.json()
console.log(`  HTTP ${res.status}  code=${out.code}  msg=${out.message ?? ''}`)
if (out.code === 0) {
  console.log(`  ✅ 专栏收藏成功`)
  process.exit(0)
} else {
  const hints = { '-101': 'cookie失效', '-111': 'csrf不对', '-400': '请求错误', '-404': '专栏不存在' }
  if (hints[String(out.code)]) console.log(`  提示：${hints[String(out.code)]}`)
  process.exit(6)
}
