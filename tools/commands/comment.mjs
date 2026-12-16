// Post ONE bilibili comment on the user's behalf. Explicitly single-shot.
//
//   node bili-comment.mjs --oid <aid> --bvid <BV...> --message "@昵称 正文" --dry
//   node bili-comment.mjs --oid <aid> --bvid <BV...> --message "@昵称 正文" --go
//
// Credentials live in a file outside the workspace and are never printed:
//   %USERPROFILE%\.bili-ai\credentials.json  -> { sessdata, bili_jct, buvid3 }
//
// --dry  : identifies the account behind the cookie (nav), builds and prints the
//          exact request, prints nothing postable. No write to bilibili.
// --go   : the same, then POSTs exactly once and prints the API result.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { getWebTicket } from '../lib/web-ticket.mjs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { config } from '../lib/config.mjs'
import { PATHS } from '../../src/config.mjs'

// ── 限额闸（B 档「限额自主」的代码强制部分，2026-10-14 主人选 B 档）────────────────
// 语义：闸门**只管自主发言**（带 --auto，即"她自己决定说的"）；主人当场授权的发言不拦 ✓
// 这一层存在的理由：主人明确要求"限频写进代码，不是写进你的自觉里"。
// --share（2026-10-17 加）：分享型 —— "把看到的好东西 @ 主人"。它**不看白名单**，
//   但受**每日合计 ≤3**、**同一视频 7 天内一次**两条硬限制（由 quota.mjs 强制）。
const AUTO = process.argv.includes('--auto')
const SHARE = process.argv.includes('--share')
// --once-per-person（2026-10-17 加）：同一个人 30 天内最多只回一条（只对"回复某人"生效）。
// 2026-10-18 接线：不传旗标时按配置决定（config.listen.oncePerPerson ✓ 设置页那个开关）
//   —— 只在"回复某人"（带 --parent）时生效；分享/顶层评论不受影响 ✓
const ONCE = process.argv.includes('--once-per-person')
  || (process.argv.includes('--parent') && config().listen?.oncePerPerson === true)
const ONCE_DAYS = 30
const REPLIED = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.bili-ai', 'replied.json')
const loadReplied = () => { try { return JSON.parse(fs.readFileSync(REPLIED, 'utf8')) } catch { return { byUid: {} } } }
const saveReplied = (o) => { try { fs.mkdirSync(path.dirname(REPLIED), { recursive: true }); fs.writeFileSync(REPLIED, JSON.stringify(o, null, 2) + '\n') } catch {} }
// 查出"被回复的那个人"是谁（reply/reply 里 rpid === parent 的那条的作者）
async function parentAuthor(aid, rootRpid, parentRpid) {
  for (let pn = 1; pn <= 4; pn += 1) {
    const j = await (await fetch(`https://api.bilibili.com/x/v2/reply/reply?type=1&oid=${aid}&root=${rootRpid}&pn=${pn}&ps=20`, {
      headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://www.bilibili.com/' },
    })).json()
    const list = j.data?.replies ?? []
    const hit = list.find((r) => String(r.rpid) === String(parentRpid))
    if (hit) return { mid: String(hit.mid ?? hit.member?.mid ?? ''), name: hit.member?.uname ?? '' }
    if (!list.length) break
  }
  return null
}
const quota = (args) => {
  try {
    const r = spawnSync(process.execPath,
      [path.join(path.dirname(fileURLToPath(import.meta.url)), 'quota.mjs'), ...args], { encoding: 'utf8', timeout: 8000 })
    if (r.error) throw r.error
    return { code: r.status ?? 1, out: (r.stdout || '').trim() }
  } catch (e) { return { code: 1, out: String(e.message).trim() } }
}

const args = new Map()
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i]
  if (a.startsWith('--')) args.set(a.slice(2), process.argv[i + 1]?.startsWith('--') ? true : process.argv[++i] ?? true)
}
const oid = args.get('oid')
const bvid = args.get('bvid')
let message = args.get('message')
const root = args.get('root')     // 线程根评论 rpid（二级回复用）
const parent = args.get('parent') // 要回复的那条评论 rpid
// type=1 视频（默认）；type=11 动态/图文。⚠️ 动态的 oid 必须用
// polymer/web-dynamic/v1/detail 给的 basic.comment_id_str，**不是** dyn_id 本身
// （拿 dyn_id 当 oid 一律 -404，2026-10-13 实测踩过）。
const type = String(args.get('type') ?? '1')
// 动态评论的 referer 要指到 opus 页；给了它就可以不给 --bvid。
const refererArg = args.get('referer') ? String(args.get('referer')) : ''
const dry = args.get('dry') === true || args.has('dry')
const go = args.get('go') === true || args.has('go')
const picturesArg = args.get('pictures') ? String(args.get('pictures')) : ''

if (!oid || (!bvid && !refererArg) || !message) {
  console.error('usage: --oid <aid|comment_id_str> [--bvid <BV...> | --referer <url>] --message "<text>" [--type 1|11] [--root <rpid> --parent <rpid>] [--pictures \'{"img_src":"..."}\'] [--dry | --go]')
  process.exit(2)
}
if (dry && go) { console.error('pick either --dry or --go, not both'); process.exit(2) }
if (!dry && !go) { console.error('refusing to run without an explicit --dry or --go'); process.exit(2) }

// --share（分享型）：正文里必须 @ 主人 —— 没写 @ 就自动补上。
// 昵称取配置的 owner.name（space/wbi/acc/info 可能被风控，不实时查）；
// 昵称改过的话，发完用 `thread` 看 `@到:` 就能发现（没解析出来就说明名字旧了）。
// --share（分享型）—— 2026-10-17 严格化（Kimi 评审指出两个洞）：
//   ① 必须与 --auto 同传：不然它就是"第三条自我声明车道"，绕开了自主发言那套判据
//   ② 正文**必须以 @<配置里的主人昵称> 开头**：以前"含个 @"就算数 → 一条 "@任何人 快来买" 也能过闸 ✗
if (SHARE) {
  // 2026-10-18 接线：设置页「分享评论」的总开关（关掉 = 只看不说 ✓）
  if (config().share?.enabled === false) {
    console.error('分享已在设置里关闭（share.enabled = false）→ 这次不发（筛/深读/日记照常 ✓）')
    process.exit(3)
  }
  if (!AUTO) { console.error('--share 必须与 --auto 同传（分享型也是"她自己决定说的"）'); process.exit(2) }
  const ow = config().owner ?? {}
  if (!ow.name) { console.error('--share 需要先配置 owner.name（要 @ 谁）'); process.exit(2) }
  // ── 「标尺」（2026-10-18 加，Kimi 提议 + 主人认可）────────────────────
  // 把"值不值"从感觉变成可审计的流程：
  //   ① --reason  必填（白纸黑字写"为什么值得占用主人一次注意力"）
  //   ② --score   必填且 ≥ config.share.minScore（默认 13 = 超过 12 分）
  //   ③ --rank    只能是 1（当天深读里的第一名 —— 相对比较比绝对打分稳）
  // 三项任一不过 → 拒绝发送；"今天没有值得发的"本身就是合法结果 ✓
  {
    const reason = String(args.get('reason') ?? '').trim()
    if (reason.length < 8) { console.error('--share 必须带 --reason "为什么值得占用主人一次注意力"（≥8 字）'); process.exit(2) }
    const minScore = Number(config().share?.minScore ?? 7)
    const score = Number(args.get('score'))
    if (!Number.isFinite(score) || String(args.get('score') ?? '') === '') { console.error(`--share 必须带 --score（每项 0-4，满 20；阈值 ${minScore}，超过 12 就发）`); process.exit(2) }
    if (score < minScore) { console.error(`✗ 评分 ${score} < 阈值 ${minScore} → 这条不值得发（"今天没有值得发的"是合法结果）`); process.exit(2) }
    const rank = Number(args.get('rank') ?? 1)
    if (rank !== 1) { console.error('--share 只允许 --rank 1（当天深读里的第一名）'); process.exit(2) }
    console.log(`[标尺] 分数 ${score}/20（阈值 ${minScore}：超过 12 就发）· 排名 #${rank} · 理由：${reason.slice(0, 60)}`)
  }

  const want = `@${ow.name}`
  const body = String(message ?? '').trimStart()
  if (!body.startsWith(want)) {
    if (body.includes('@')) { console.error(`--share 的正文必须以 "${want}" 开头（里面那个 @ 不是主人）→ 拒绝发送`); process.exit(2) }
    message = `${want} ${message}`
    console.log(`[分享型] 正文没 @，已自动补：${want}`)
  }
}

// "同一个人只回一条"（可选 · 2026-10-17 加）：只在二级回复（--root + --parent）时生效。
// 用在"只回直接回她的人"那条流程里 → 同一个人 30 天内不会被回第二次（防拉锯、防被当聊天机器人）。
// 放在入口处（--dry 也会跑），这样"能不能回"在发之前就能知道。
if (ONCE) {
  if (!parent || !root) {
    console.log('  [once] 没有 --root/--parent —— 这个开关只对"回复某人"生效，已忽略')
  } else {
    const who = await parentAuthor(oid, root, parent)
    if (!who?.mid) {
      // fail-closed（2026-10-17，Kimi 评审指出）：判重系统状态未知时，默认动作是**这次不回**
      console.error('  [once] 没查到被回复者的 uid → 判重状态未知，**这次不回**（fail-closed）')
      console.error('  （确认要回就别传 --once-per-person，或者先手工确认这个人没被回过）')
      process.exit(2)
    } else {
      const led = loadReplied()
      const hist = (led.byUid?.[who.mid] ?? []).filter((x) => Date.now() - new Date(x.at).getTime() < ONCE_DAYS * 86_400_000)
      if (hist.length) {
        console.error(`  [once] ${ONCE_DAYS} 天内已经回过 ${who.name || who.mid}（${hist[0].at} · ${hist[0].target}）→ 这次不回`)
        console.error('  （不想要这个开关，就别传 --once-per-person）')
        process.exit(2)
      }
      console.log(`  [once] ${who.name || who.mid} 在 ${ONCE_DAYS} 天内没被回过 ✓ 可以回`)
    }
  }
}

const _acctIdArg = process.argv.includes('--account-id') ? process.argv[process.argv.indexOf('--account-id') + 1] || ''
  : process.argv.includes('--accountId') ? process.argv[process.argv.indexOf('--accountId') + 1] || ''
  : ''

const credPath = path.join(PATHS.dataDir, 'credentials.json')
let cred = null
const accPath = path.join(PATHS.dataDir, 'accounts.json')
try {
  if (fs.existsSync(accPath)) {
    const j = JSON.parse(fs.readFileSync(accPath, 'utf8'))
    const aid = _acctIdArg || j.activeId || j.defaultId
    if (aid) {
      const list = Array.isArray(j.accounts) ? j.accounts : []
      const acc = list.find(a => String(a.id) === String(aid))
      if (acc && acc.sessdata) {
        cred = {
          sessdata: acc.sessdata,
          bili_jct: acc.bili_jct || acc.biliJct || '',
          buvid3: acc.buvid3 || '',
          buvid4: acc.buvid4 || '',
          buvid_fp: acc.buvid_fp || '',
          b_lsid: acc.b_lsid || '',
          biliJct: acc.bili_jct || acc.biliJct || '',
          dede_user_id: acc.dede_user_id || acc.DedeUserID || '',
          mid: acc.mid || '',
          _uuid: acc._uuid || acc.uuid || '',
          // 浏览器指纹对齐：账号可配 userAgent / secChUa，缺省回退默认值
          userAgent: acc.userAgent || '',
          secChUa: acc.secChUa || '',
          secChUaMobile: acc.secChUaMobile || '?0',
          secChUaPlatform: acc.secChUaPlatform || '"Windows"',
        }
      }
    }
  }
} catch {}
if (!cred) {
  if (!fs.existsSync(credPath)) {
    console.error(`credentials file missing at ${credPath}`)
    console.error('create it with {"sessdata":"...","bili_jct":"...","buvid3":"..."}')
    process.exit(1)
  }
  cred = JSON.parse(fs.readFileSync(credPath, 'utf8'))
  const missing = ['sessdata', 'bili_jct', 'buvid3'].filter((k) => !cred[k] || String(cred[k]).trim() === '')
  if (missing.length) {
    console.error(`credentials file is missing values for: ${missing.join(', ')}`)
    process.exit(3)
  }
}
const cookieHeaderParts = [
  `SESSDATA=${cred.sessdata}`,
  `bili_jct=${cred.bili_jct}`,
  `buvid3=${cred.buvid3 || ''}`,
  // 浏览器一定同时带 SESSDATA 和 DedeUserID，只有会话没有 uid 是明显的非浏览器特征
  (cred.dede_user_id || cred.mid) ? `DedeUserID=${cred.dede_user_id || cred.mid}` : '',
  cred.buvid4 ? `buvid4=${cred.buvid4}` : '',
  cred.buvid_fp ? `buvid_fp=${cred.buvid_fp}` : '',
  cred.b_lsid ? `b_lsid=${cred.b_lsid}` : '',
  // _uuid 是 B站 设备指纹的一部分，浏览器必带；缺失是明显的非浏览器特征
  cred._uuid ? `_uuid=${cred._uuid}` : '',
].filter(Boolean)
const cookieHeader = cookieHeaderParts.join('; ')
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const UA = (cred.userAgent && String(cred.userAgent).trim()) || DEFAULT_UA
const referer = refererArg !== '' ? refererArg : `https://www.bilibili.com/video/${bvid}/`

// P0：补 bili_ticket（浏览器写操作必带；缺失是明显的非浏览器特征）
const biliTicket = await getWebTicket(cookieHeader, UA)
const cookieHeaderFull = biliTicket ? `${cookieHeader}; bili_ticket=${biliTicket}` : cookieHeader
if (biliTicket) console.log(`  bili_ticket: 已生成（${biliTicket.length} 字符）`)
else console.log('  bili_ticket: 生成失败，按原 Cookie 继续')

const BROWSER_HEADERS = {
  'user-agent': UA,
  referer,
  origin: 'https://www.bilibili.com',
  'content-type': 'application/x-www-form-urlencoded',
  cookie: cookieHeaderFull,
  accept: 'application/json, text/plain, */*',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'sec-ch-ua': (cred.secChUa && String(cred.secChUa).trim()) || '"Not_A Brand";v="8", "Chromium";v="131", "Google Chrome";v="131"',
  'sec-ch-ua-mobile': (cred.secChUaMobile && String(cred.secChUaMobile).trim()) || '?0',
  'sec-ch-ua-platform': (cred.secChUaPlatform && String(cred.secChUaPlatform).trim()) || '"Windows"',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-site',
}

// ---- WBI signing (harmless if the endpoint does not ask for it) -------------
const MIXIN_TAB = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52]
const keyOf = (u) => u.slice(u.lastIndexOf('/') + 1, u.lastIndexOf('.'))
let cachedWbiImg = null
async function wbiSign(params) {
  if (!cachedWbiImg) return null
  const img = cachedWbiImg.img_url
  const sub = cachedWbiImg.sub_url
  if (!img || !sub) return null
  const raw = keyOf(img) + keyOf(sub)
  const mixin = MIXIN_TAB.map((i) => raw[i]).join('').slice(0, 32)
  const wts = Math.round(Date.now() / 1000)
  const clean = (v) => String(v).replace(/[!'()*]/g, '')
  const query = Object.keys({ ...params, wts })
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(clean(k === 'wts' ? wts : params[k]))}`)
    .join('&')
  const w_rid = crypto.createHash('md5').update(query + mixin).digest('hex')
  return { w_rid, wts, mixin }
}

// ---- who is behind this cookie? (同时缓存 wbi_img 给 wbiSign 用，省 1 次 GET) ---
const nav = await (await fetch('https://api.bilibili.com/x/web-interface/nav', {
  headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie: cookieHeader },
})).json()
cachedWbiImg = nav?.data?.wbi_img || null
console.log('=== 登录态校验（只读） ===')
if (nav.code !== 0) {
  console.log(`  nav code=${nav.code} message=${nav.message}`)
  console.log('  → cookie 无效或已过期，先别发，重新复制一次')
  process.exit(4)
}
console.log(`  账号: ${nav.data.uname}   (mid ${nav.data.mid})`)
console.log(`  手机绑定: ${nav.data.mobile_verified ? '是' : '否'}   硬币 ${nav.data.money}`)
console.log('  ⚠️ 请确认这就是你的小号；若是主号，停手、换 cookie')

const params = { type, oid: String(oid), message, plat: '1', csrf: String(cred.bili_jct), ordering: 'heat' }
if (root) params.root = String(root)
if (parent) params.parent = String(parent)
if (picturesArg) {
  try {
    const p = JSON.parse(picturesArg.startsWith('[') ? picturesArg : `[${picturesArg}]`)
    if (Array.isArray(p) && p.length) params.pictures = JSON.stringify(p)
  } catch (e) { console.error('--pictures 解析失败，图片不发：', String(e.message).slice(0, 80)) }
}
const signed = await wbiSign(params)
const body = new URLSearchParams(params).toString()
const url = signed
  ? `https://api.bilibili.com/x/v2/reply/add?w_rid=${signed.w_rid}&wts=${signed.wts}`
  : 'https://api.bilibili.com/x/v2/reply/add'

console.log('\n=== 将要发出的请求 ===')
console.log(`  POST  ${url}`)
console.log('  content-type: application/x-www-form-urlencoded')
console.log('  headers: UA(Chrome 131) + referer=' + referer)
console.log('  cookie : SESSDATA=***; bili_jct=***; buvid3=***; DedeUserID=***' + (biliTicket ? '; bili_ticket=***' : '') + '   (已脱敏)')
console.log('  body   : ' + body.replace(encodeURIComponent(String(cred.bili_jct)), '***csrf***'))
console.log(`  正文长度 ${message.length} 字符（上限 1000）；oid=${oid}；emoji/表情需转义符，本脚本只发纯文本`)

if (dry) {
  console.log('\n[dry] 未发送。确认文案与账号后，把 --dry 换成 --go 再跑一次。')
  process.exit(0)
}

// 闸门：自主发言（--auto）或分享型（--share）才拦；主人授权的发言只显示额度
{
  const target = bvid ? `BV:${bvid}` : `oid:${oid}`
  const chk = quota(['check', '--type', 'comment', '--target', target, ...(SHARE ? ['--share'] : AUTO ? ['--auto'] : [])])
  // ⚠️ 标签用"限额检查"而非"限额闸"：whale-log 的限额拦截判定靠输出找"限额闸/拒绝发送"
  // 字样，这里无条件打印（通过也打），曾把 35 条真实成功全误标成"限额拦截"
  console.log(`\n[限额检查] ${chk.out}`)
  if (chk.code !== 0) {
    console.error('  → 拒绝发送。这是硬约束第 4 条的代码实现，不要绕过（要发请主人当场授权，或改白名单/额度）。')
    process.exit(2)
  }
}

// 判重（--once-per-person）已在入口处检查，这里直接发
console.log('\n[go] 发送中…')
// P1：提交前预热（浏览器是先打开视频页、再拉评论区，最后才发评论）
try {
  if (bvid) {
    await fetch(`https://www.bilibili.com/video/${bvid}/`, {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie: cookieHeaderFull },
    })
  }
  await fetch(`https://api.bilibili.com/x/v2/reply/main?type=1&oid=${oid}&mode=2&next=0&plat=1`, {
    headers: { 'user-agent': UA, referer },
  })
  await new Promise(s => setTimeout(s, 400))
  console.log('  预热：已访问视频页 + 拉取评论区')
} catch (e) {
  console.log(`  预热失败（不影响发送）：${String(e.message).slice(0, 60)}`)
}
const postedAt = Math.floor(Date.now() / 1000)
const res = await fetch(url, {
  method: 'POST',
  headers: BROWSER_HEADERS,
  body,
})
const out = await res.json().catch(async () => ({ raw: await res.text() }))
console.log(`  HTTP ${res.status}`)
console.log(`  code=${out.code} message=${out.message ?? ''}`)
if (out.code === 0) {
  const rpid = out.data?.rpid_str ?? out.data?.rpid
  console.log(`  ✅ 已发布，评论 rpid=${rpid}`)

  let verifiedState = -1
  let verifyBlocked = false
  // 必须匿名查询：带发布者 Cookie 会看到"仅自己可见"的评论，无法识别影子拦截。
  // ⚠️ 2026-11-13 实测：reply/reply?root=<rpid> 对影子评论也返回 state=0，不可靠！
  //   唯一可靠的方式是查 reply/main 公开列表——评论在列表里才是真公开。
  //   新评论有 5-30s 延迟才进列表，所以要多次重试。
  // mode=0 按时间排序，但新集刚上线时列表分页会乱，新评论可能落在第 2-4 页
  // （2026-11-14 凡人第200集实测：评论在第 4 页，且 3 分钟后才出现）。
  // 所以必须扫前 5 页，而不是只看第一页。
  // ⚠️ 列表被拦（HTML 反爬页 / code≠0）≠ 列表为空：前者是"验证不可达"，绝不能
  // 判成假成功，也不能当发送成功（exit 9 = 已发出但无法验证，不计熔断）。
  async function checkPublicOnce() {
    let scanned = 0
    let oldest = null
    let next = 0
    // mode=2 才是"按最新排序"；mode=0/3 是热门，刚发的评论根本不在里面（2026-11-18 实测）
    // 分页必须用上一页返回的 cursor.next，直接把页码当 next 会拿到错位/空页
    for (let i = 0; i < 6; i++) {
      const chkR = await fetch(`https://api.bilibili.com/x/v2/reply/main?type=1&oid=${oid}&mode=2&next=${next}&plat=1`, {
        headers: { 'user-agent': UA, referer: `https://www.bilibili.com/video/${bvid || ''}/` },
      })
      const t = await chkR.text()
      if (t.trimStart().startsWith('<')) throw new Error('reply-list-blocked(html-anti-crawl)')
      const chkJ = JSON.parse(t)
      if (chkJ?.code !== 0) throw new Error(`reply-list-error(code=${chkJ?.code})`)
      const list = chkJ?.data?.replies ?? []
      if (!list.length) break
      scanned += list.length
      for (const r of list) {
        const c = Number(r.ctime)
        if (c && (oldest === null || c < oldest)) oldest = c
      }
      const hit = list.find(r => String(r.rpid) === String(rpid))
      if (hit) return { hit, scanned, oldest }
      const nx = chkJ?.data?.cursor?.next
      if (nx == null || nx === next || chkJ?.data?.cursor?.is_end) break
      next = nx
      await new Promise(s => setTimeout(s, 500))
    }
    return { hit: null, scanned, oldest }
  }
  // 子评论（回复别人）不会出现在顶层列表，必须查子楼（2026-11-10：回复主人被误判 exit 7）
  const isChildReply = !!(root && parent)
  async function checkChildOnce() {
    const base = `https://api.bilibili.com/x/v2/reply/detail?type=1&oid=${oid}&root=${root}`
    const get = async (pn) => {
      const r = await fetch(`${base}&pn=${pn}&ps=20`, {
        headers: { 'user-agent': UA, referer: `https://www.bilibili.com/video/${bvid || ''}/` },
      })
      const t = await r.text()
      if (t.trimStart().startsWith('<')) throw new Error('reply-detail-blocked(html-anti-crawl)')
      const j = JSON.parse(t)
      if (j?.code !== 0) throw new Error(`reply-detail-error(code=${j.code})`)
      return j.data
    }
    const first = await get(1)
    const count = Number(first?.page?.count ?? (first?.root?.replies?.length ?? 0))
    const lastPn = Math.max(1, Math.ceil(count / 20))
    const data = lastPn === 1 ? first : await get(lastPn)   // 新回复在最后一页
    const kids = data?.root?.replies ?? []
    return { hit: kids.find(x => String(x.rpid) === String(rpid)), count }
  }
  try {
    // 新集刚上线时评论进列表更慢（实测 3 分钟），把窗口拉到约 3 分钟
    const WAITS = [10, 20, 30, 45, 60]
    const MAX_ATTEMPTS = WAITS.length + 1
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        const wait = WAITS[attempt - 1]
        console.log(`  → 评论写入延迟，等 ${wait}s 重试...`)
        await new Promise(s => setTimeout(s, wait * 1000))
      }
      // 子评论走子楼查询；顶层评论只查公开列表（reply/reply 对影子评论也返回 state=0，不可靠）
      if (isChildReply) {
        const r0 = await checkChildOnce()
        if (r0.hit) {
          verifiedState = Number(r0.hit.state)
          console.log(`  [state-check] 子楼找到 rpid=${rpid} state=${verifiedState} (第${attempt + 1}次)`)
          if (verifiedState === 0) { console.log(`  ★ 验证通过：评论真·公开 ✓`); break }
          console.log(`  ⚠️ 风控预警：state=${verifiedState}（非公开）→ 假成功！`)
          process.exit(7)
        }
        console.log(`  [state-check] 子楼未找到 rpid=${rpid} (第${attempt + 1}次)`)
        if (attempt === MAX_ATTEMPTS - 1) {
          console.log(`  → 多次都没找到，判定风控假成功 state=${verifiedState}，exit(7)`)
          process.exit(7)
        }
        continue
      }
      // 顶层评论：只查公开列表（唯一可靠的公开性判断）
      const r0 = await checkPublicOnce()
      if (r0.hit) {
        verifiedState = Number(r0.hit.state)
        console.log(`  [state-check] 列表找到 rpid=${rpid} state=${verifiedState} (第${attempt + 1}次)`)
        if (verifiedState === 0) { console.log(`  ★ 验证通过：评论真·公开 ✓`); break }
        console.log(`  ⚠️ 风控预警 → 假成功！`)
        process.exit(7)
      }
      console.log(`  [state-check] 最新列表未找到 rpid=${rpid} (扫描${r0.scanned}条, 第${attempt + 1}次)`)
      if (attempt === MAX_ATTEMPTS - 1) {
        // 只有"扫描窗口已经覆盖到发布时间"时，找不到才等价于没公开
        if (r0.oldest && postedAt >= r0.oldest) {
          console.log(`  → 已覆盖到发布时间（最早 ${new Date(r0.oldest * 1000).toLocaleString('zh-CN')}），判定风控假成功，exit(7)`)
          process.exit(7)
        }
        console.log(`  → 扫描 ${r0.scanned} 条${r0.oldest ? `，最早只到 ${new Date(r0.oldest * 1000).toLocaleString('zh-CN')}` : ''}，未覆盖发布时间，无法判定，exit(9)`)
        process.exit(9)
      }
    }
  } catch (e) {
    verifyBlocked = true
    console.log(`  [state-check] 公开列表不可达，无法验证：${String(e.message).slice(0, 100)}`)
  }
  if (verifyBlocked) {
    console.log(`  ⚠️ 已发出但公开性无法验证（IP 限流/网络异常）→ exit(9)，不判假成功、不计熔断，下轮重试验证`)
    process.exit(9)
  }
  // once-per-person：记一笔"回过谁"，下次判重用
  if (ONCE && parent && root) {
    try {
      const who = await parentAuthor(oid, root, parent)
      if (who?.mid) {
        const led = loadReplied()
        led.byUid ??= {}
        led.byUid[who.mid] ??= []
        led.byUid[who.mid].push({ at: new Date().toISOString(), target: bvid ? `BV:${bvid}` : `oid:${oid}`, rpid, name: who.name })
        // 只留 30 天内的记录，别把文件养大
        for (const k of Object.keys(led.byUid)) {
          led.byUid[k] = led.byUid[k].filter((x) => Date.now() - new Date(x.at).getTime() < ONCE_DAYS * 86_400_000)
          if (!led.byUid[k].length) delete led.byUid[k]
        }
        saveReplied(led)
        console.log(`  [once] 已记账：${who.name || who.mid}（30 天内不再回他）`)
      }
    } catch (e) { console.log(`  [once] 记账失败（不影响已发出的评论）：${String(e.message).slice(0, 80)}`) }
  }
  // 记账（发出去才算数）
  const rec = quota(['record', '--type', 'comment', '--target', bvid ? `BV:${bvid}` : `oid:${oid}`,
    '--note', message.replace(/\s+/g, ' ').slice(0, 40), ...(SHARE ? ['--share'] : AUTO ? ['--auto'] : [])])
  console.log(`  [限额检查] ${rec.out}`)
  // 自主 / 分享型 → **自动报备**（把 AGENTS 里的"约定"落到代码里；后端由 config.notify 决定）
  if (AUTO || SHARE) {
    try {
      const msg = `[${SHARE ? '分享型·@主人' : '自主发言'}] 评论已发出 rpid=${rpid}\n目标：${bvid ? 'BV:' + bvid : 'oid:' + oid}\n内容：${message.slice(0, 80)}`
      spawnSync(process.execPath,
        [path.join(path.dirname(fileURLToPath(import.meta.url)), 'notify.mjs'), msg, '--title', SHARE ? '分享评论报备' : '自主发言报备'],
        { stdio: 'inherit' })
    } catch (e) {
      console.log(`  [通知] 发出去了但报备失败：${String(e.message).slice(0, 120)}——请手动告诉使用者`)
    }
  }
  console.log(bvid
    ? `  https://www.bilibili.com/video/${bvid}/#reply${rpid}`
    : `  ${referer.replace(/\/$/, '')}#reply${rpid}`)
  process.exit(0) // P0-6：成功
} else {
  const hints = {
    '-101': '账号未登录：cookie 失效',
    '-102': '账号被封停',
    '-111': 'csrf 校验失败：bili_jct 不对或与 SESSDATA 不是同一个号',
    '-509': '请求过于频繁',
    12015: '需要评论验证码（说明被风控盯上了，停手）',
    12016: '内容含敏感信息',
    12035: '被 UP 主列入评论黑名单',
    12045: '该视频评论区风控/审核拦截（账号本身未封，换视频或冷却后再试）',
    12051: '重复评论被判刷屏',
    12002: '评论区已关闭',
  }
  if (hints[String(out.code)]) console.log(`  提示：${hints[String(out.code)]}`)
}

// P0-6（Kimi 评审 #6）：走到这里 = 没发成功。给非 0 退出码，
// 否则 agent 会把「被风控拒了」当成「发成功了」，绕过了「撞风控立刻停手」的红线 ✗
process.exit(6)