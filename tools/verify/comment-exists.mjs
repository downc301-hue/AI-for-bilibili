// 复核一条评论到底有没有"公开"出去。
//
// 判据（2026-11-18 修订）：
//   唯一可靠的"公开"证据 = 匿名请求评论区主列表（reply?sort=2）里翻到这条。
//   注意：reply/reply?root=<rpid> 对影子评论也会返回 code=0 + state=0，
//   无论带不带 Cookie 都不可作为公开判据，只能用来取评论元数据。
//   另外：匿名列表可能被限流返回空（code=0 但没有 replies），需与"评论关闭"区分。
//
// 用法:
//   node comment-exists.mjs <rpid> <aid|-> [bvid]       # 已知 rpid 复核
//   node comment-exists.mjs --mid <mid> <aid|-> [bvid]  # 只知道账号，查其公开评论
import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
const MID_MODE = argv[0] === '--mid'
const MID = MID_MODE ? argv[1] : null
const RPID = MID_MODE ? null : argv[0]
const AID_ARG = MID_MODE ? argv[2] : argv[1]
const BVID = MID_MODE ? argv[3] : argv[2]
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const REF = BVID ? `https://www.bilibili.com/video/${BVID}/` : 'https://www.bilibili.com/'

if ((!RPID && !MID) || (!AID_ARG && !BVID)) {
  console.error('用法:\n  node comment-exists.mjs <rpid> <aid|-> [bvid]\n  node comment-exists.mjs --mid <mid> <aid|-> [bvid]')
  process.exit(2)
}

// aid 优先用 bvid 解析，避免手抄错
let AID = AID_ARG && AID_ARG !== '-' ? AID_ARG : null
if (BVID) {
  try {
    const v = await (await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${BVID}`, { headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' } })).json()
    if (v.code === 0 && v.data?.aid) AID = v.data.aid
  } catch {}
}
if (!AID) { console.error('无法解析 aid，请提供 aid 或有效的 bvid'); process.exit(2) }
console.log(`[0] bvid=${BVID || '-'} aid=${AID}${MID ? ` 目标 mid=${MID}` : ` 目标 rpid=${RPID}`}`)

if (BVID) {
  const a = await fetch(`https://www.bilibili.com/video/${BVID}/`, {
    headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', 'accept-language': 'zh-CN,zh;q=0.9' },
  })
  const html = await a.text()
  console.log(`[a] 视频页 HTTP ${a.status}，${html.length} 字节`)
  if (RPID) {
    const n = html.split(RPID).length - 1
    console.log(`    页面含 rpid ${RPID}: ${n > 0 ? `是（${n} 处）` : '否（SSR 只渲染首屏，否≠不存在）'}`)
  }
}

// [b] 元数据（不可作为公开判据）
let metaExists = false
let metaCtime = null
if (RPID) {
  const b = await fetch(`https://api.bilibili.com/x/v2/reply/reply?type=1&oid=${AID}&root=${RPID}&pn=1&ps=20`, {
    headers: { 'user-agent': UA, referer: REF },
  })
  const bd = await b.json()
  console.log(`\n[b] reply/reply（元数据）HTTP ${b.status} code=${bd.code}`)
  const root = bd.data?.root
  if (root) {
    metaExists = true
    metaCtime = root.ctime || null
    console.log(`    存在 ✓ ${root.member?.uname} (mid ${root.mid}) state=${root.state} like=${root.like}`)
    if (root.ctime) console.log(`    时间: ${new Date(root.ctime * 1000).toLocaleString('zh-CN')}`)
    console.log(`    正文: ${String(root.content?.message ?? '').slice(0, 90)}`)
  } else {
    console.log('    查不到 —— 这条评论多半不存在/已被删')
  }
}

// [d] 匿名主列表：唯一可靠的公开判据
//     用 reply/main?mode=2（按最新排序）+ plat=1 分页；mode=0/3 是热门排序，查不到刚发的评论
let found = null
let total = null
let listEmpty = false
let blocked = null
let scanned = 0
let oldestCtime = null
try {
  for (let pn = 0; pn <= 4; pn += 1) {
    const u = `https://api.bilibili.com/x/v2/reply/main?type=1&oid=${AID}&mode=2&next=${pn}&plat=1`
    const r = await fetch(u, { headers: { 'user-agent': UA, referer: REF } })
    const t = await r.text()
    if (t.trimStart().startsWith('<')) { blocked = 'HTML 反爬页'; break }
    const rd = JSON.parse(t)
    if (rd.code !== 0) { blocked = `code=${rd.code} ${rd.message}`; break }
    total = rd.data?.cursor?.all_count ?? total
    const list = rd.data?.replies
    if (list === null || !list?.length) { if (scanned === 0) listEmpty = true; break }
    scanned += list.length
    oldestCtime = Math.min(...list.map(x => x.ctime || 0))
    const hit = list.find(x => (RPID ? String(x.rpid) === String(RPID) : String(x.mid) === String(MID)))
    if (hit) { found = { pn: pn + 1, hit }; break }
  }
  if (found) {
    const { pn, hit } = found
    console.log(`\n[d] 主列表（最新）第 ${pn} 页命中 ✓ ${hit.member?.uname} (mid ${hit.mid}) state=${hit.state} like=${hit.like} rpid=${hit.rpid}`)
    console.log(`    时间: ${new Date(hit.ctime * 1000).toLocaleString('zh-CN')}`)
    console.log(`    正文: ${String(hit.content?.message ?? '').slice(0, 90)}`)
  } else if (blocked) {
    console.log(`\n[d] 主列表不可达：${blocked}（-352 多为风控，稍后重试）`)
  } else {
    const span = oldestCtime ? `${Math.round((Date.now() / 1000 - oldestCtime) / 60)} 分钟前` : '-'
    console.log(`\n[d] 匿名主列表（最新）已扫 ${scanned} 条（最早到 ${span}），未命中；公开总数 ${total ?? '未知'}`)
  }
} catch (e) {
  console.log(`\n[d] 跳过：${e.message}`)
}

// 判断"没扫到"是否等价于"没公开"：评论发布时间必须晚于扫描窗口的最早时间
let inWindow = false
if (!found && !blocked && !listEmpty && oldestCtime) {
  if (MID_MODE) {
    inWindow = true // 只知道账号，无法确定时间；默认按"刚发"处理
  } else if (metaCtime) {
    inWindow = metaCtime >= oldestCtime
  }
}

console.log('')
if (found) {
  console.log('=== 结论：✅ 真公开（匿名主列表可见）===')
  process.exit(0)
}
if (listEmpty || blocked) {
  console.log(`=== 结论：⚠️ 无法判断（${blocked || '匿名列表为空，可能限流或评论关闭'}，稍后重试）===`)
  process.exit(1)
}
if (!MID_MODE && !metaExists) {
  console.log('=== 结论：❌ 查不到这条评论（不存在或已删除）===')
  process.exit(1)
}
if (!inWindow) {
  console.log('=== 结论：⚠️ 无法判断（评论时间早于扫描窗口，该视频评论太多，未覆盖到）===')
  process.exit(1)
}
console.log('=== 结论：⚠️ 影子屏蔽 / 仅自己可见 / 审核中（匿名主列表看不到）===')
process.exit(1)
