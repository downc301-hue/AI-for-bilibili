// 投币名单：查看主人哪些作品投过、哪些没投（按发布时间从早到晚）。
// 用法: node coin-ledger.mjs [--json]
import fs from 'node:fs'
import path from 'node:path'
import { PATHS } from '../../src/config.mjs'

const LEDGER_FILE = path.join(PATHS.dataDir, 'coin-ledger.json')
const asJson = process.argv.includes('--json')

let ledger = { videos: {} }
try { ledger = JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8')) } catch {}

const videos = Object.values(ledger.videos || {})
  .filter(v => v && v.bvid)
  .sort((a, b) => (Number(a.pubTs) || Infinity) - (Number(b.pubTs) || Infinity))

const dateOf = (ts) => {
  const n = Number(ts || 0)
  if (!n) return '未知日期'
  return new Date(n * 1000).toISOString().slice(0, 10)
}
const stateLabel = (v) => {
  const m = v.multiply != null ? Number(v.multiply) : null
  if (v.state === 'full' || (m != null && m >= 2)) return '已投满'
  if (v.state === 'coined' || (m != null && m === 1)) return '已投1'
  if (v.state === 'uncoined' || (m != null && m === 0)) return '未投'
  if (v.state === 'blocked') return '禁止投币'
  if (v.state === 'failed') return '失败'
  return '待确认'
}

if (asJson) {
  console.log(JSON.stringify({
    updatedAt: ledger.updatedAt || 0,
    ownerMid: ledger.ownerMid || '',
    lastRun: ledger.lastRun || null,
    videos: videos.map(v => ({ ...v, stateLabel: stateLabel(v) })),
  }, null, 2))
  process.exit(0)
}

const counts = {}
for (const v of videos) counts[stateLabel(v)] = (counts[stateLabel(v)] || 0) + 1

console.log(`投币名单 · ownerMid=${ledger.ownerMid || '?'} · 共 ${videos.length} 条`)
const updated = ledger.updatedAt ? new Date(ledger.updatedAt).toLocaleString('zh-CN') : '-'
console.log(`最近更新: ${updated}`)
if (ledger.lastRun) {
  console.log(`最近一次: ${ledger.lastRun.date || '-'} 结果=${ledger.lastRun.result || '-'}${ledger.lastRun.bvid ? ` BV=${ledger.lastRun.bvid}` : ''}`)
}
console.log(`统计: ${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(' · ') || '(空)'}`)
console.log('')

if (!videos.length) {
  console.log('名单为空。等 follow-await 运行一次 runDailyCoinToOwner 后会自动建立。')
  process.exit(0)
}

const pad = (s, n) => String(s).padEnd(n)
console.log(`${pad('发布日期', 12)}  ${pad('BV', 14)}  ${pad('已投', 5)}  ${pad('状态', 8)}  ${pad('最近code', 10)}  标题`)
for (const v of videos) {
  const mult = v.multiply != null ? `${v.multiply}/2` : '-/2'
  const code = v.lastCode != null ? String(v.lastCode) : '-'
  console.log(`${pad(dateOf(v.pubTs), 12)}  ${pad(v.bvid, 14)}  ${pad(mult, 5)}  ${pad(stateLabel(v), 8)}  ${pad(code, 10)}  ${String(v.title || '').slice(0, 40)}`)
}
