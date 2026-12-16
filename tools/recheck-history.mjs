// 历史评论匿名复核（2026-11-01 影子拦截实锤后的一次性纠错工具）
//
// 背景：v0.9.7 之前，评论"公开可见"的判定带的是发布者 Cookie —— 被影子拦截
// 欺骗（作者视角 state=0，全世界看不到）。whale-log 里 2026-10-28 以来一批
// success=true 的记录是假的，UI 日记面板的绿色"✓公开可见"徽章跟着错。
//
// 本脚本用**唯一可信判据**（匿名查 /x/v2/reply/main?mode=0，按时间排序，翻页翻到
// 覆盖发评时刻为止）逐条重查，dry 模式只打印判定，--go 才回写：
//   - 查不到 → success=false, fakeSuccess=true, 附 recheck 标记（UI 显示"假成功"）
//   - 查得到 → 保留原判，附 recheck.visible=true
//   - 子回复（note 以"回复主人"开头）/ 专栏（cv 目标）→ 判据不适用，跳过
//
//   node tools/recheck-history.mjs            # dry，只看判定
//   node tools/recheck-history.mjs --go       # 备份后回写
//   node tools/recheck-history.mjs --since 2026-10-28
import fs from 'node:fs'
import path from 'node:path'
import { PATHS } from '../src/config.mjs'

const GO = process.argv.includes('--go')
const sinceIdx = process.argv.indexOf('--since')
const SINCE = sinceIdx > -1 ? process.argv[sinceIdx + 1] : '2026-10-28'
const LOG = PATHS.whaleLogFile
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const sleep = (ms) => new Promise(s => setTimeout(s, ms))
const norm = (s) => String(s || '').replace(/\s+/g, '')

const aidCache = new Map()
// B 站偶尔回风控 HTML 页，解析失败重试 2 次（3s 间隔），仍失败返回 null（调用方保守处理）
async function getJson(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' } })
      const text = await res.text()
      if (text.trimStart().startsWith('<')) throw new Error('html-anti-crawl')
      return JSON.parse(text)
    } catch (e) {
      if (i === 2) { console.log(`  [warn] 请求失败(${e.message}) ${url.slice(0, 60)}...`); return null }
      await sleep(3000)
    }
  }
}
async function resolveAid(bvid) {
  if (aidCache.has(bvid)) return aidCache.get(bvid)
  const j = await getJson(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`)
  const aid = j?.code === 0 ? String(j.data.aid) : null
  aidCache.set(bvid, aid)
  return aid
}

// 匿名拉时间序评论，翻到"页尾时间早于发评时刻"为止（评论多被顶下去也能覆盖到），最多 8 页。
// 返回 covered：是否真正拿到了覆盖发评时刻的列表数据。
// ⚠️ 请求被反爬拦截（HTML/code≠0）或 8 页都翻不到发评时刻 → covered=false，
// 此时**没有证据**，调用方必须保守跳过，绝不能把"没查到"当成"被吞"。
async function collectReplies(aid, postedTs) {
  const msgs = []
  for (let next = 0; next < 8; next++) {
    const j = await getJson(`https://api.bilibili.com/x/v2/reply/main?type=1&oid=${aid}&mode=0&next=${next}&plat=1`)
    if (!j || j?.code !== 0) return { msgs, covered: false }
    const list = j?.data?.replies ?? []
    for (const r of list) msgs.push({ text: r.content?.message ?? '', mid: r.mid, ctime: r.ctime, rpid: r.rpid })
    if (!list.length) return { msgs, covered: true } // code=0 且列表为空 → 该视频现在就没有可见评论
    const oldest = list[list.length - 1].ctime
    if (oldest < postedTs - 120) return { msgs, covered: true } // 已翻过发评时刻
    await sleep(800)
  }
  return { msgs, covered: false } // 超热视频 8 页盖不住 → 证据不足
}

const lines = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean)
const entries = lines.map(l => { try { return JSON.parse(l) } catch { return null } })
let checked = 0, flipped = 0, kept = 0, skipped = 0, unverifiable = 0

for (let i = 0; i < entries.length; i++) {
  const e = entries[i]
  if (!e || e.kind !== 'comment') continue
  if (e.at < SINCE) continue
  if (e.fakeSuccess === true && !e.recheck) continue          // 已被判假的，不动
  if (e.success !== true && !e.recheck) continue              // 只复核"声称成功"的
  const note = e.note || ''
  if (note.startsWith('回复主人')) { console.log(`[skip] 子回复判据不适用 ${e.at} ${e.target}`); skipped++; continue }
  if (!String(e.target || '').startsWith('BV')) { console.log(`[skip] 非视频目标 ${e.at} ${e.target}`); skipped++; continue }
  const m = note.match(/"([^"]{4,})"/)
  if (!m) { console.log(`[skip] 无正文快照 ${e.at} ${e.target}`); skipped++; continue }
  const snippet = norm(m[1]).slice(0, 20)
  if (snippet.length < 6) { console.log(`[skip] 快照太短 ${e.at} ${e.target}`); skipped++; continue }

  checked++
  const postedTs = Math.floor(new Date(e.at).getTime() / 1000)
  const aid = await resolveAid(e.target)
  if (!aid) { console.log(`[warn] 解析 aid 失败 ${e.target} → 保守跳过`); skipped--; entries[i]._skip = true; continue }
  const { msgs: replies, covered } = await collectReplies(aid, postedTs)
  const hit = replies.find(r => norm(r.text).includes(snippet))
  await sleep(500)

  if (hit) {
    kept++
    e.recheck = { at: new Date().toISOString(), visible: true, method: 'anon-mode3' }
    console.log(`[keep] ${e.at} ${e.target} → 匿名可见（rpid ${hit.rpid}）`)
  } else if (!covered) {
    unverifiable++
    console.log(`[hold] ${e.at} ${e.target} → 列表不可达/未覆盖发评时刻，无证据不改判`)
  } else {
    flipped++
    console.log(`[FLIP] ${e.at} ${e.target} → 匿名列表覆盖发评时刻仍不可见 → 改判假成功 (${note.slice(0, 42)}...)`)
    if (GO) {
      e.success = false
      e.fakeSuccess = true
      e.recheck = { at: new Date().toISOString(), visible: false, method: 'anon-mode3' }
    }
  }
}

console.log(`\n=== 复核完成：查 ${checked} 条，可见保留 ${kept} 条，改判假成功 ${flipped} 条，证据不足搁置 ${unverifiable} 条，跳过 ${skipped} 条 ===`)

if (GO) {
  const backup = LOG + '.bak-recheck-' + new Date().toISOString().slice(0, 10)
  fs.copyFileSync(LOG, backup)
  fs.writeFileSync(LOG, entries.map(e => e ? JSON.stringify(e) : '').join('\n') + '\n')
  console.log(`已回写 ${LOG}（备份：${backup}）`)
} else {
  console.log('（dry 模式未写文件；确认无误后加 --go 回写）')
}
