// 浏览器传输层发评 —— Web UI「评论风控测试」用（模拟手动发评论）
// 走与日常发评相同的 bsk Edge 驱动路径（tools/lib/bsk-comment.mjs），
// 不再用 Node fetch 直接 POST /x/v2/reply/add（API 路径容易被影子屏蔽）。
//
// 用法：
//   node tools/commands/comment-browser.mjs --bvid <BV...> --message "..." --dry   # 打开页面、激活评论框、填文案，不点发布
//   node tools/commands/comment-browser.mjs --bvid <BV...> --message "..." --go    # 真实点击发布并匿名核验
// 退出码与 sendCommentViaBrowser 对齐：0 公开可见 / 7 shadow / 9 无法核验 / 12 浏览器不可用(跳过)
import fs from 'node:fs'
import path from 'node:path'
import { PATHS } from '../../src/config.mjs'
import { sendCommentViaBrowser, parseVerifiedState } from '../lib/bsk-comment.mjs'

const args = new Map()
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]
  if (a.startsWith('--')) args.set(a.slice(2), process.argv[i + 1]?.startsWith('--') ? true : process.argv[++i] ?? true)
}
const bvid = String(args.get('bvid') || '').trim()
let aid = String(args.get('oid') || args.get('aid') || '').trim()
const message = String(args.get('message') || '').trim()
const root = String(args.get('root') || '').trim()
const parent = String(args.get('parent') || '').trim()
const targetAuthor = String(args.get('author') || '').trim()
const targetContent = String(args.get('content') || '').trim()
const dryRun = args.has('dry')
const go = args.has('go')
if (!bvid || !message || dryRun === go) {
  console.error('usage: --bvid <BV...> --message "..." [--root <rpid> --parent <rpid> --author <昵称> --content <原文>] --dry|--go')
  process.exit(2)
}

let cfg = {}
try { cfg = JSON.parse(fs.readFileSync(PATHS.configFile, 'utf8')) } catch {}
const bcfg = cfg.browserComment || {}
if (bcfg.enabled === false) {
  console.log('❌ 浏览器评论未启用（config.browserComment.enabled = false）')
  process.exit(12)
}

// 活跃账号与 Edge 登录账号一致性校验（与 follow-await 的串号保护对齐）
let credMid = ''
try {
  const j = JSON.parse(fs.readFileSync(path.join(PATHS.dataDir, 'accounts.json'), 'utf8'))
  const act = (j.accounts || []).find(a => String(a.id) === String(j.activeId))
  credMid = String(act?.mid || '')
} catch {}
const botMid = String(bcfg.accountMid || credMid || '')
if (credMid && bcfg.accountMid && credMid !== String(bcfg.accountMid)) {
  console.log(`⚠️ 当前活跃账号(mid=${credMid}) 不是 Edge 登录账号(mid=${bcfg.accountMid})，为避免串号已跳过`)
  process.exit(12)
}

if (!aid || aid === '0') {
  try {
    const v = await (await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
      headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://www.bilibili.com/' },
    })).json()
    aid = String(v?.data?.aid || '')
  } catch {}
}
if (!aid) {
  console.log(`❌ 查不到 ${bvid} 的 aid（视频不存在或网络异常）`)
  process.exit(12)
}

const isChildReply = !!(root && parent)
console.log(`=== 浏览器模拟手动发评（${dryRun ? '模拟跑，不发布' : '真发'}）===`)
console.log(`  目标: ${bvid} (aid=${aid})${isChildReply ? ` · 回复评论 root=${root}` : ''}`)
console.log(`  账号: mid=${botMid || '?'} · 传输: bsk Edge（${String(bcfg.bskPath || 'bsk').split(/[\\/]/).pop()}）`)
console.log(`  文案: ${message}`)
console.log(isChildReply
  ? '  流程: 打开视频页 → 找到目标评论点「回复」→ 激活回复框 → 填入文案' + (dryRun ? '（不点发布）' : ' → 点发布 → 匿名核验公开性')
  : '  流程: 打开视频页 → 找评论框 → 真实点击激活 → 填入文案' + (dryRun ? '（不点发布）' : ' → 点发布 → 匿名核验公开性'))
console.log('  ⏳ 请稍候（期间不要操作 Edge 窗口）...')

const r = await sendCommentViaBrowser({
  bskPath: bcfg.bskPath || 'bsk',
  scope: bcfg.scope || 'doubao-bot',
  bvid, aid, message, botMid,
  dryRun,
  watch: { enabled: false },
  root, parent, targetAuthor, targetContent,
  onEvent: (ev) => { if (ev.note) console.log(`  · ${ev.note}`) },
})

console.log('\n--- 过程输出 ---')
console.log(String(r.out || '').trim())
console.log('--- 结果 ---')
if (dryRun) {
  if (r.code === 0) {
    console.log(`  ✅ 模拟完成：浏览器在线、页面可见、${isChildReply ? '回复框' : '评论框'}已激活、文案已填入、发布按钮已定位；未点发布`)
    console.log('[dry] 未发送。确认没问题后再点「② 真发 · 测风控」')
    process.exit(0)
  }
  console.log(`  ❌ 模拟失败（code=${r.code}）：浏览器不可用 / ${isChildReply ? '目标评论或回复框' : '评论框'}未加载或未激活，详见上方过程输出`)
  process.exit(r.code || 12)
}
const status = parseVerifiedState(r.out)
if (r.code === 0) {
  console.log(`  ★ 验证通过：${isChildReply ? '回复' : '评论'}真·公开 ✓（rpid=${r.rpid || '?'} state=${status ?? 0}）`)
  process.exit(0)
}
if (r.code === 7) {
  console.log(`  ⚠️ 风控预警：已发出但匿名公开列表暂未查到（state=${status ?? '?'}），可能被影子或无权限，exit 7`)
  process.exit(7)
}
if (r.code === 9) {
  console.log(`  ⚠️ 已发出但公开列表不可达，无法核验（state=${status ?? 'unknown'}），exit 9`)
  process.exit(9)
}
console.log(`  ⏭️ 浏览器传输不可用/跳过未发送（exit ${r.code}），详见上方过程输出`)
process.exit(r.code || 12)
