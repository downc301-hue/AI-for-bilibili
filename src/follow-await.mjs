import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { PATHS } from './config.mjs'
import { chat } from './doubao-client.mjs'

process.on('unhandledRejection', (err) => { console.error('[ERR] unhandledRejection:', err?.message || err) })
process.on('uncaughtException', (err) => { console.error('[ERR] uncaughtException:', err?.message || err) })

const REAL_USER_HOMEDIR = PATHS.realHome

function spawnEnv() {
  const env = { ...process.env }
  if (process.env.USERPROFILE !== REAL_USER_HOMEDIR) {
    env.USERPROFILE = REAL_USER_HOMEDIR
    env.HOME = REAL_USER_HOMEDIR
  }
  return env
}

const DATA_DIR = PATHS.dataDir
const CRED_FILE = PATHS.credFile
const MAIN_CFG = PATHS.configFile
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json')
const cred = JSON.parse(fs.readFileSync(CRED_FILE, 'utf8'))
const mainCfg = JSON.parse(fs.readFileSync(MAIN_CFG, 'utf8'))

const OWNER_MID = String(mainCfg.bili?.ownerMid || '')
const OWNER_NAME = mainCfg.bili?.ownerName || 'owner'
const SELF_MID = String(mainCfg.bili?.selfMid || '')
const AI_COMMENT_PROB = Number(mainCfg.bili?.aiCommentProb ?? 1.0)
const AT_PROB = 0.2

function loadActiveCreds() {
  try {
    const a = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'))
    const activeId = a.activeId || ''
    const list = Array.isArray(a.accounts) ? a.accounts : []
    const active = list.find(x => x.id === activeId)
    if (active && active.sessdata) return active
  } catch {}
  try { return JSON.parse(fs.readFileSync(CRED_FILE, 'utf8')) } catch { return {} }
}

function makeHeaders() {
  const c = loadActiveCreds()
  const sd = decodeURIComponent(c.sessdata || '')
  const bj = c.bili_jct || c.biliJct || ''
  const bv = c.buvid3 || ''
  const cookie = `SESSDATA=${sd}; bili_jct=${bj}; buvid3=${bv}`
  return { 'user-agent': UA, referer: 'https://space.bilibili.com/', cookie }
}

function tryLoadAllCreds() {
  try {
    const a = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'))
    const list = Array.isArray(a.accounts) ? a.accounts : []
    return list.filter(x => x.sessdata)
  } catch { return [] }
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

const KAOMOJI_POOL = [
  '(◕ᴗ◕✿)', '(๑˃̵ᴗ˂̵)', '(✿◠‿◠)', '(๑ ๑)ﾉ',
  '(ᕑᗢᓫᕑ)', '(╬ ಠ益ಠ)', '( ･᷄ὢ･᷅ )',
  '(๑ˉ∀ˉ๑)', '✧*｡٩(ˊᗜˋ*)و✧*｡',
  '(╥﹏╥)', "(´•ω•)ノ",
  '👀', '( ͡° ͜ʖ ͡°)',
  '(๑•̀ㅂ•́)و✧', '👍',
  '(≧∇≦)ﾉ', '(✺ω✺)', 'Σ(°Д°;)',
  '(⊙ω⊙)', '(๑•̀ㅂ•́)و✧', '😈',
  '(✧ω✧)', '(◕‿◕)', '(๑◕‿◕)',
  '(づ｡◕‿‿◕｡)づ', '(ง •̀_•́)ง',
]

function pickKaomoji() {
  return KAOMOJI_POOL[Math.floor(Math.random() * KAOMOJI_POOL.length)]
}

const args = process.argv.slice(2)
const get = (k, d) => {
  const i = args.indexOf('--' + k)
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d
}
const INTERVAL = Math.max(180, Number(get('interval', '300')))
const QUIET = args.includes('--quiet')
const ONLY_WHITELIST = args.includes('--only-whitelist')
const DRY_RUN = args.includes('--dry')
const NO_COMMENT = args.includes('--no-comment')

const DANMU_TEMPLATES = [
  '哈哈哈哈哈哈',
  '笑死我了',
  '前方高能！',
  '有意思~',
  '牛啊牛啊',
  '学到了学到了',
  '哈哈 可以的',
  '这波不错',
  '666',
  '种草了',
  '有意思有意思',
  '确实确实',
  '哈哈笑死',
  '这挺好的',
  '学到了~',
]

const PROCESSED_FILE = path.join(DATA_DIR, 'follow-processed.json')
const CONFIG_FILE = path.join(DATA_DIR, 'follow-config.json')
const COMMENT_GUARD_FILE = path.join(DATA_DIR, 'comment-guard.json')

function getActiveAccountId() {
  try {
    const a = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'))
    return a.activeId || a.defaultId || 'default'
  } catch { return 'default' }
}

function getToday() { return new Date().toISOString().slice(0, 10) }

function loadGuardMap() {
  const m = readJson(COMMENT_GUARD_FILE, {}) || {}
  const today = getToday()
  let mutated = false
  for (const [aid, g] of Object.entries(m)) {
    if (g.date !== today) {
      const prevBlocked = g.blocked === true
      const prevDate = g.date || '?'
      g.date = today
      g.attempts = 0
      g.success = false
      g.blocked = false
      if (prevBlocked) {
        console.log(`\n   [guard] 账号(${aid}) 昨日(${prevDate})评论被风控熔断，今日恢复探活`)
      }
      mutated = true
    }
  }
  if (mutated) writeJson(COMMENT_GUARD_FILE, m)
  return m
}

function readGuard(aid) {
  const m = loadGuardMap()
  const g = m[aid] || { date: getToday(), attempts: 0, success: false, blocked: false }
  m[aid] = g
  return g
}

function writeGuard(aid, patch) {
  const m = loadGuardMap()
  const g = m[aid] || { date: getToday(), attempts: 0, success: false, blocked: false }
  Object.assign(g, patch)
  g.lastOpBy = aid
  g.lastOpTs = Date.now()
  m[aid] = g
  writeJson(COMMENT_GUARD_FILE, m)
  return g
}

function isCommentSwitchOn() {
  try {
    const c = JSON.parse(fs.readFileSync(PATHS.configFile, 'utf8'))
    if (!c.comments) return true
    return c.comments.enabled !== false
  } catch { return true }
}

function canComment(aid) {
  if (!isCommentSwitchOn()) {
    console.log(`   [GUARD] 全局评论开关已关闭，所有评论暂停（测试风控模式）`)
    return false
  }
  const g = readGuard(aid)
  if (g.blocked) {
    console.log(`   [GUARD] 账号(${aid})今日评论已熔断，跳过（被控 ${g.attempts} 次）`)
    return false
  }
  return true
}

// ── 探针模式（2026-11-01 主人批准）──────────────────────────────────────
// 背景：小号第三方视频评论 100% 影子拦截期。每天只发 1 条主动评论当"试纸"，
// 靠匿名验证探风控是否松开；其余主动评论（含主人视频补评）一律暂停。
// 三连 / 弹幕 / 回主人 @ 照常。开关在 comment-probe-mode.json，每次现读、改完即时生效。
const PROBE_MODE_FILE = path.join(DATA_DIR, 'comment-probe-mode.json')
const PROBE_FILE = path.join(DATA_DIR, 'comment-probe.json')
const PROBE_DAILY_LIMIT = 1
function probeModeOn() {
  return readJson(PROBE_MODE_FILE, {}).enabled === true
}
function probeUsed(aid) {
  const p = readJson(PROBE_FILE, {})
  if (p.date !== getToday()) return 0
  return p.byAccount?.[aid] || 0
}
function markProbe(aid) {
  const p = readJson(PROBE_FILE, {})
  const next = p.date === getToday() ? p : { date: getToday(), byAccount: {} }
  next.byAccount = next.byAccount || {}
  next.byAccount[aid] = (next.byAccount[aid] || 0) + 1
  writeJson(PROBE_FILE, next)
}

function readJson(p, fb) { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return fb } }
function writeJson(p, obj) {
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n')
  } catch {}
}

let whaleLogPath = null
function getWhaleLogPath() {
  if (whaleLogPath) return whaleLogPath
  try {
    fs.mkdirSync(path.dirname(PATHS.whaleLogFile), { recursive: true })
  } catch {}
  whaleLogPath = PATHS.whaleLogFile
  return whaleLogPath
}
function writeWhaleLog(entry) {
  try {
    const p = getWhaleLogPath()
    const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n'
    fs.appendFileSync(p, line)
  } catch {}
}

const processed = new Set(readJson(PROCESSED_FILE, []))
const config = readJson(CONFIG_FILE, {})
const whitelist = new Set((config.whitelist || []).map(String))
const blacklist = new Set((config.blacklist || []).map(String))
const minAgeSec = Number(config.minAgeSec || 0)

// 关键词模板已全部移除（2026-10-31）：模板复用是影子拦截实锤触发点，
// AI 短评已成为主路径，关键词匹配降级不再需要。
const KEYWORD_TEMPLATES = []

// 兜底模板：仅在 AI 生成连续失败时使用。
// 要求：短、口语化、不带 @、不含"前排/占位/沙发"等灌水词。
const FALLBACK_TEMPLATES = (config.templates || [
  `看完了，挺有意思的`,
  `内容不错，支持一下`,
  `这视频有点东西`,
]).filter(Boolean)

function matchKeywords(title) {
  if (!title) return null
  const lower = title.toLowerCase()
  for (const g of KEYWORD_TEMPLATES) {
    for (const k of g.kw) {
      if (lower.includes(k.toLowerCase())) {
        return g.tpl[Math.floor(Math.random() * g.tpl.length)] + ' ' + pickKaomoji()
      }
    }
  }
  return null
}

function pickFallbackTemplate() {
  // 「前排占个座」已被实锤影子拦截（2026-10-31 双视角验证），默认文案永久停用该句式
  if (FALLBACK_TEMPLATES.length === 0) return `这期有点意思~ @${OWNER_NAME} ` + pickKaomoji()
  return FALLBACK_TEMPLATES[Math.floor(Math.random() * FALLBACK_TEMPLATES.length)] + ' ' + pickKaomoji()
}

async function generateAIComment(title, isOwner = false) {
  const ownerTag = `@${OWNER_NAME}`
  // 低频引流（2026-10-31 主人定）：非主人视频仅 ~20% 带 @主人，其余纯路人观众口吻
  const withAt = !isOwner && Math.random() < AT_PROB
  const atInstruction = isOwner
    ? '不要 @ 任何人（这是 UP 主本人的视频）'
    : withAt
      ? `自然融入一次 ${ownerTag}（引流用），不要 @ 其他任何人`
      : '不要 @ 任何人，纯路人观众口吻'
  const sys = `你是 B 站普通观众，看完视频随手写一条 20-50 字的短评。
- 紧扣视频标题，像真人随口一说，可以带点小情绪或小个性
- ${atInstruction}
- 句尾可带一个可爱颜文字（(◕ᴗ◕✿) (✺ω✺) (๑ˉ∀ˉ๑) 👀 👍 任选一个）
- 禁止：换行、markdown、双引号、"前排/占位/沙发"这类灌水词、通用夸奖套话
只输出评论正文，不要任何解释。`
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const resp = await chat([
        { role: 'system', content: sys },
        { role: 'user', content: `视频标题："${title || '(无标题)'}"\n写一条 20-50 字的短评：` }
      ], { max_tokens: 120, temperature: 0.9 })
      let text = (resp.content || '').trim().replace(/[\r\n]+/g, ' ')
      text = text.replace(/^["「『]|["」』]$/g, '').trim()
      if (text.length < 20 || text.length > 50) continue
      if (withAt) {
        if (!text.includes(ownerTag)) {
          text = /@\S+/.test(text) ? text.replace(/@\S+/g, ownerTag) : text.trim() + ' ' + ownerTag
        }
      } else {
        text = text.replace(/@\S+\s*/g, '').trim()
      }
      const kaomojiInText = /[\(\(].*[)\)]|👀|👍|✧|😈/.test(text.slice(-10))
      if (!kaomojiInText) text = text + ' ' + pickKaomoji()
      return text
    } catch (e) {
      console.log(`   [AI-comment] err: ${e.message}`)
      return null
    }
  }
  console.log('   [AI-comment] 两次生成都没落在 20-50 字，降级模板')
  return null
}

// 模板降级路径也遵守 20% @ 规则（isOwner 时永远剥掉 @）
function maybeStripAt(msg, isOwner) {
  const ownerAt = `@${OWNER_NAME}`
  if (isOwner || Math.random() >= AT_PROB) {
    return msg.replace(new RegExp(`${ownerAt}\\s*`, 'g'), '').replace(/\s{2,}/g, ' ').trim()
  }
  return msg
}

async function pickCommentMsg(title, isOwner = false) {
  // AI 短评优先；AI 失败才降级到关键词/兜底模板
  if (AI_COMMENT_PROB > 0 && Math.random() < AI_COMMENT_PROB) {
    const ai = await generateAIComment(title, isOwner)
    if (ai) return { msg: ai, source: 'ai' }
  }
  const matched = matchKeywords(title)
  if (matched) return { msg: maybeStripAt(matched, isOwner), source: 'keyword' }
  return { msg: maybeStripAt(pickFallbackTemplate(), isOwner), source: 'fallback' }
}

async function runArchiveActions(video) {
  const flag = DRY_RUN ? '--dry' : '--go'
  const scriptsDir = path.join(process.cwd(), 'tools', 'commands')
  const runTool = (name, toolArgs) => new Promise((resolve) => {
    const proc = spawn(process.execPath, [path.join(scriptsDir, name + '.mjs'), ...toolArgs], {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: process.cwd(),
      env: spawnEnv(),
    })
    let out = ''
    proc.stdout.on('data', d => { out += d.toString(); process.stdout.write(`   > ${d}`) })
    proc.stderr.on('data', d => process.stderr.write(`   > ERR ${d}`))
    proc.on('close', (code) => resolve({ code, out }))
  })

  if (video.type === 'article') {
    console.log(`   [archiver] 专栏 cv${video.articleId} 点赞 (${DRY_RUN ? 'DRY' : 'REAL'})`)
    const rLike = await runTool('like-article', ['--cv', String(video.articleId), flag])
    const ok = rLike.out.includes('成功')
    console.log(`   ${ok ? '[OK]' : rLike.out.includes('重复') || rLike.out.includes('65006') ? '[SKIP]' : '[FAIL]'} like`)
    writeWhaleLog({
      kind: 'tool_call',
      tool: 'like',
      note: `专栏点赞 ${video.upName || ''} ${video.title || ''}`.slice(0, 80),
      target: 'cv' + video.articleId,
      success: ok,
    })
    await new Promise(s => setTimeout(s, 1500))
    return
  }

  console.log(`   [archiver] B号三连 (like+fav+share, ${DRY_RUN ? 'DRY' : 'REAL'})`)

  const rLike = await runTool('like-archive', ['--aid', String(video.aid), '--bvid', video.bvid, flag])
  console.log(`   ${rLike.out.includes('成功') ? '[OK]' : rLike.out.includes('重复') ? '[SKIP]' : '[FAIL]'} like`)

  const rFav = await runTool('fav', ['--aid', String(video.aid), '--bvid', video.bvid, flag])
  console.log(`   ${rFav.out.includes('成功') ? '[OK]' : rFav.out.includes('默认') ? '[DIR]' : '[FAIL]'} fav`)

  const rShare = await runTool('share', ['--aid', String(video.aid), '--bvid', video.bvid, flag])
  console.log(`   ${rShare.out.includes('成功') || rShare.out.includes('已') ? '[OK]' : rShare.out.includes('重复') ? '[SKIP]' : '[FAIL]'} share`)

  const allOk = rLike.out.includes('成功') && rShare.out.includes('成功')
  writeWhaleLog({
    kind: 'tool_call',
    tool: 'archive',
    note: `三连 ${video.upName || ''} ${video.title || ''}`.slice(0, 80),
    target: video.bvid || video.articleId || '',
    success: allOk,
  })

  await new Promise(s => setTimeout(s, 1500))
}

async function runDanmu(video) {
  if (video.type !== 'video') {
    console.log('   [danmu] 专栏无弹幕，跳过')
    return
  }
  const msg = DANMU_TEMPLATES[Math.floor(Math.random() * DANMU_TEMPLATES.length)]
  const flag = DRY_RUN ? "--dry" : "--go"
  const scriptsDir = path.join(process.cwd(), "tools", "commands")
  console.log("   [danmu] \"" + msg + "\"")
  try {
    const proc = spawn(process.execPath, [
      path.join(scriptsDir, "danmu.mjs"),
      "--oid", String(video.aid),
      "--bvid", video.bvid,
      "--message", msg,
      flag,
    ], {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: process.cwd(),
      env: spawnEnv(),
    })
    proc.stdout.on("data", d => process.stdout.write("   > " + d.toString()))
    proc.stderr.on("data", d => process.stderr.write("   > ERR " + d.toString()))
    await new Promise(res => proc.on("close", res))
    writeWhaleLog({
      kind: 'tool_call',
      tool: 'danmu',
      note: `弹幕 "${msg}" → ${video.upName || ''}`.slice(0, 80),
      target: video.bvid,
      success: true,
    })
  } catch (e) {
    console.log("   [danmu] err:", e.message)
  }
}
const startedAt = Math.floor(Date.now() / 1000)

function parseFeedItems(items) {
  const out = []
  for (const it of items) {
    const a = it?.modules?.module_author
    const ar = it?.modules?.module_dynamic?.major?.archive
    const art = it?.modules?.module_dynamic?.major?.article
    if (ar?.bvid) {
      out.push({
        type: 'video',
        bvid: ar.bvid,
        title: String(ar.title || '').replace(/<[^>]+>/g, ''),
        aid: ar.aid || '',
        upMid: a?.mid || 0,
        upName: a?.name || '?',
        pubTs: a?.pub_ts || 0,
        play: Number(ar.stat?.play || 0),
      })
    } else if (art?.id) {
      out.push({
        type: 'article',
        bvid: '',
        articleId: String(art.id),
        title: String(art.title || '').replace(/<[^>]+>/g, ''),
        aid: '',
        upMid: a?.mid || 0,
        upName: a?.name || '?',
        pubTs: a?.pub_ts || 0,
        play: 0,
      })
    }
  }
  return out
}

async function fetchFeed() {
  const r = await fetch('https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all?type=video&page=1&timezone_offset=-480&platform=web', { headers: makeHeaders() })
  const j = await r.json()
  if (j?.code !== 0) throw new Error(`code=${j?.code} ${j?.message ?? ''}`)
  return parseFeedItems(j?.data?.items || [])
}

async function fetchOwnerFeed() {
  if (!OWNER_MID) return []
  const r = await fetch(`https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all?host_mid=${OWNER_MID}&type=video&page=1&timezone_offset=-480&platform=web`, { headers: makeHeaders() })
  const j = await r.json()
  if (j?.code !== 0) throw new Error(`owner feed code=${j?.code} ${j?.message ?? ''}`)
  return parseFeedItems(j?.data?.items || [])
}

async function fetchPopularVideos() {
  const r = await fetch('https://api.bilibili.com/x/web-interface/popular?ps=30&pn=1', { headers: makeHeaders() })
  const j = await r.json()
  if (j?.code !== 0) throw new Error(`popular code=${j?.code} ${j?.message ?? ''}`)
  const out = []
  for (const v of (j?.data?.list || [])) {
    if (v.bvid && v.aid) {
      out.push({
        type: 'video',
        bvid: v.bvid,
        aid: v.aid,
        title: String(v.title || '').replace(/<[^>]+>/g, ''),
        upMid: v.owner?.mid || 0,
        upName: v.owner?.name || '热门',
        pubTs: Number(v.pubdate || Math.floor(Date.now() / 1000)),
        play: Number(v.stat?.view || 0),
      })
    }
  }
  return out
}

let idleCount = 0
async function runIdleActivity() {
  idleCount++
  const popular = await fetchPopularVideos().catch(e => { console.log(`   [idle] popular err: ${e.message}`); return [] })
  const kwList = (mainCfg.preferences?.like || []).filter(Boolean)
  const keyword = kwList.length ? kwList[Math.floor(Math.random() * kwList.length)] : ''

  const pool = popular.filter(x => !processed.has('vid:' + x.bvid))
  if (!pool.length) { console.log(`   [idle] 热门池空，跳过`); return }

  const pick = pool[Math.floor(Math.random() * Math.min(3, pool.length))]
  const key = 'vid:' + pick.bvid
  if (processed.has(key)) return
  processed.add(key)
  saveProcessed()

  console.log(`\n[IDLE #${idleCount}] 没人更新 ≫ 热门三连 + 弹幕${keyword ? ` (关键词: ${keyword})` : ''}`)
  console.log(`   BV=${pick.bvid} aid=${pick.aid} play=${pick.play} title=${pick.title.slice(0, 50)}`)
  if (pick.upName) console.log(`   UP主: ${pick.upName}`)

  await runArchiveActions(pick)
  await runDanmu(pick)
  await new Promise(s => setTimeout(s, 2000 + Math.random() * 3000))
  writeWhaleLog({
    kind: 'thought',
    event: 'idle-round',
    note: `空闲补位 #${idleCount} 热门互动完成 ${pick.upName || ''} ${pick.title || ''}`.slice(0, 80),
    target: pick.bvid,
  })
}

const SELF_CHECK_FILE = path.join(DATA_DIR, 'owner-self-check.json')
const SYNC_CHECK_FILE = path.join(DATA_DIR, 'follow-sync-last.json')
const COIN_CHECK_FILE = path.join(DATA_DIR, 'daily-coin-last.json')

async function runOwnerSelfCheck() {
  if (!OWNER_MID) return
  const today = new Date().toISOString().slice(0, 10)
  const last = readJson(SELF_CHECK_FILE, {})
  if (last.date === today) { console.log(`   [self-check] 今天已经跑过，跳过`); return }

  console.log(`\n🔍 === 主人作品补三连（owner self-check） ===`)
  let allOwnerItems = []
  try {
    for (let page = 1; page <= 3; page++) {
      const r = await fetch(`https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all?host_mid=${OWNER_MID}&type=video&page=${page}&timezone_offset=-480&platform=web`, { headers: makeHeaders() })
      const j = await r.json()
      if (j?.code !== 0) break
      const items = parseFeedItems(j?.data?.items || [])
      if (!items.length) break
      allOwnerItems.push(...items)
      await new Promise(s => setTimeout(s, 500))
    }
  } catch (e) {
    console.log(`   [self-check] 拉主人动态失败: ${e.message}`)
    return
  }

  const needTriple = allOwnerItems.filter(v => {
    const key = v.type === 'article' ? `art:${v.articleId}` : `vid:${v.bvid}`
    return !processed.has(key)
  })

  if (!needTriple.length) {
    console.log(`   [self-check] 主人的作品都三连过了 (共拉 ${allOwnerItems.length} 条)`)
    writeJson(SELF_CHECK_FILE, { date: today })
    return
  }

  console.log(`   [self-check] 拉到 ${allOwnerItems.length} 条主人作品，${needTriple.length} 条没三连`)

  for (const v of needTriple) {
    const key = v.type === 'article' ? `art:${v.articleId}` : `vid:${v.bvid}`
    processed.add(key)
    saveProcessed()
    const srcTag = v.type === 'article' ? '[ART]' : '[VIDEO]'
    const idLine = v.type === 'article'
      ? `   cv=${v.articleId}`
      : `   BV=${v.bvid} aid=${v.aid}`
    console.log(`\n   [SELF]${srcTag} ${v.title?.slice(0, 50) || '(无标题)'}`)
    console.log(idLine)

    await runArchiveActions(v)
    await runDanmu(v)
    await new Promise(s => setTimeout(s, 1500))

    if (NO_COMMENT) {
      console.log(`   [SKIP] 养号模式，不发评论`)
    } else if (probeModeOn()) {
      console.log(`   [SKIP] 探针模式：主人视频补评暂停（三连/弹幕照跑，每日探针留给第三方视频）`)
    } else {
      const aid = getActiveAccountId()
      if (!canComment(aid)) {
        console.log(`   [SKIP] 账号(${aid})保护：今日已被控，停发评论`)
      } else {
        writeGuard(aid, { attempts: (readGuard(aid).attempts || 0) + 1 })
        const { msg, source } = await pickCommentMsg(v.title || '', true)
        console.log(`   comment(${source}): ${msg}`)
        const r = await runCommentTask(msg, v)
        const ok = r.exitCode === 0
        const fakeSuccess = r.exitCode === 7
        const loggedOut = r.exitCode === 8
        if (ok) {
          console.log(`   [OK] 已发评论`)
          writeGuard(aid, { success: true, blocked: false })
        } else if (fakeSuccess) {
          console.log(`   [RISK] 假成功/仅自己可见 (exit=7) → B站风控`)
          writeGuard(aid, { blocked: true })
          console.log(`   [GUARD] 账号(${aid})触发熔断：今日停止所有评论，明日自动恢复`)
        } else if (loggedOut) {
          console.log(`   [SKIP] 账号(${aid})未登录（Cookie 失效）→ 本次不计入熔断，请到 Web UI 重新登录`)
          writeGuard(aid, { attempts: Math.max(0, (readGuard(aid).attempts || 0) - 1) })
        } else {
          console.log(`   [WARN] 评论失败 exit=${r.exitCode} → 累计失败`)
          const g = readGuard(aid)
          if ((g.attempts || 0) >= 3) {
            writeGuard(aid, { blocked: true })
            console.log(`   [GUARD] 账号(${aid})连续3次失败触发熔断：今日停评`)
          }
        }
      }
    }
    const postCommentDelay = 120000 + Math.floor(Math.random() * 180000)
    console.log(`   [throttle] 主人补评后冷却 ${Math.round(postCommentDelay/1000)}s 再继续`)
    await new Promise(s => setTimeout(s, postCommentDelay))
  }

  writeJson(SELF_CHECK_FILE, { date: today })
  console.log(`   [self-check] ✅ 今天的主人作品补三连完成`)
}

function runCommentTask(msg, video) {
  return new Promise((resolve) => {
    const task = JSON.stringify({
      name: `follow-new-${video.upName}`,
      targetUrl: `https://www.bilibili.com/video/${video.bvid}`,
      bvid: video.bvid,
      aid: String(video.aid || ''),
      template: msg,
      _source: 'follow-watch',
      _upName: video.upName,
      _title: video.title || '',
    })
    const proc = spawn(process.execPath, [path.join(process.cwd(), 'src', 'run-task-direct.mjs'), task], {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: process.cwd(),
      env: spawnEnv(),
    })
    let out = ''
    proc.stdout.on('data', d => { out += d.toString(); process.stdout.write(`   > ${d}`) })
    proc.stderr.on('data', d => { out += d.toString(); process.stderr.write(`   > ERR ${d}`) })
    proc.on('close', (code) => resolve({ out, exitCode: code }))
  })
}

function ageCheck(pubTs) {
  if (!minAgeSec) return true
  const age = startedAt - pubTs
  return age >= minAgeSec
}

function filterItems(items, skipWhitelist = false) {
  return items.filter(x => {
    const key = x.type === 'article' ? `art:${x.articleId}` : `vid:${x.bvid}`
    if (processed.has(key)) return false
    if (ONLY_WHITELIST && whitelist.size > 0 && !skipWhitelist && !whitelist.has(String(x.upMid))) return false
    if (blacklist.has(String(x.upMid))) return false
    if (minAgeSec > 0 && x.pubTs && (startedAt - x.pubTs) < minAgeSec) return false
    return true
  })
}

function saveProcessed() {
  writeJson(PROCESSED_FILE, [...processed].slice(-2000))
}

console.log(`\n=== follow-await start ===`)
console.log(`   poll every ${INTERVAL}s`)
console.log(`   owner A: ${OWNER_NAME} (mid ${OWNER_MID})`)
console.log(`   bot B self mid: ${SELF_MID}`)
console.log(`   AI 短评主路径 (prob=${AI_COMMENT_PROB}) / 兜底模板: ${FALLBACK_TEMPLATES.length} 条`)
console.log(`   whitelist: ${whitelist.size} / blacklist: ${blacklist.size}`)
console.log(`   processed baseline: ${processed.size}`)
if (OWNER_MID) console.log(`   [A-new] -> B like+fav+share+AI-comment`)
if (ONLY_WHITELIST) console.log(`   WARN: whitelist-only mode`)
if (minAgeSec > 0) console.log(`   WARN: minAgeSec=${minAgeSec}`)
if (NO_COMMENT) console.log(`   WARN: --no-comment 养号模式，三连+弹幕不发评论`)
if (DRY_RUN) console.log(`   WARN: DRY-RUN`)
console.log(`   started: ${new Date().toLocaleString('zh-CN', { hour12: false })}`)

async function runDailyFollowSync() {
  const today = new Date().toISOString().slice(0, 10)
  const last = readJson(SYNC_CHECK_FILE, {})
  if (last.date === today) return

  const scriptsDir = path.join(process.cwd(), 'tools', 'commands')
  const syncCmd = path.join(scriptsDir, 'follow-sync.mjs')
  console.log(`\n🔄 === 每日关注同步 (${today}) ===`)

  const result = await new Promise((resolve) => {
    const proc = spawn(process.execPath, [syncCmd, '--go', '--daily', '0'], {
      env: spawnEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: process.cwd(),
    })
    let out = ''
    proc.stdout.on('data', d => { out += d.toString(); process.stdout.write(d) })
    proc.stderr.on('data', d => { process.stderr.write(d) })
    proc.on('close', (code) => resolve({ code, out }))
    proc.on('error', (err) => resolve({ code: -1, out: err.message }))
  })

  const okCodes = [0, 1]
  const success = result.code >= 0 && result.code <= 2
  console.log(`   [follow-sync] exit code=${result.code} ${success ? 'OK' : 'WARN'}`)
  writeJson(SYNC_CHECK_FILE, { date: today, exitCode: result.code, ts: Date.now() })
  writeWhaleLog({
    kind: 'thought',
    event: 'daily-follow-sync',
    note: `每日关注同步 exit=${result.code} ${success ? '完成' : '异常'}`.slice(0, 80),
  })
}

async function fetchOwnerSpaceVideos() {
  if (!OWNER_MID) return []
  const delay = ms => new Promise(r => setTimeout(r, ms))

  console.log(`   方案1: 关注流 type=video 过滤主人视频 (翻10页)...`)
  for (let page = 1; page <= 10; page++) {
    try {
      const r = await fetch(`https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all?type=video&page=${page}&timezone_offset=-480&platform=web`, { headers: makeHeaders() })
      const j = await r.json()
      if (j?.code !== 0) continue
      const items = j?.data?.items || []
      if (!items.length) break
      const ownerVideos = parseFeedItems(items).filter(v => v.type === 'video' && v.aid && v.bvid && String(v.upMid) === String(OWNER_MID))
      console.log(`   page=${page}: ${items.length} 条 → 主人视频 ${ownerVideos.length} 条`)
      if (ownerVideos.length) return ownerVideos
    } catch {}
    await delay(600)
  }

  console.log(`   方案2: 主人 Space HTML 页面解析...`)
  try {
    const r = await fetch(`https://space.bilibili.com/${OWNER_MID}`, {
      headers: {
        'user-agent': UA,
        'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'sec-ch-ua': '"Not_A Brand";v="8", "Chromium";v="120"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Windows"',
        'sec-fetch-dest': 'document',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-site': 'none',
        'sec-fetch-user': '?1',
        'upgrade-insecure-requests': '1',
      }
    })
    const html = await r.text()
    let videos = []
    const stateMatch = html.match(/window\.__INITIAL_STATE__\s*=\s*(\{)/)
    if (stateMatch) {
      const startBraceIdx = html.indexOf('{', stateMatch.index)
      let depth = 0, endIdx = -1
      for (let i = startBraceIdx; i < html.length; i++) {
        if (html[i] === '{') depth++
        else if (html[i] === '}') { depth--; if (depth === 0) { endIdx = i + 1; break } }
      }
      if (endIdx > startBraceIdx) {
        try {
          const jsonStr = html.slice(startBraceIdx, endIdx)
          const state = JSON.parse(jsonStr)
          const vlist = state?.spaceArchive?.list?.vlist || []
          videos = vlist.filter(v => v.bvid && v.aid).map(v => ({
            type: 'video',
            bvid: v.bvid, aid: String(v.aid),
            title: String(v.title || '').replace(/<[^>]+>/g, ''),
            upMid: OWNER_MID, upName: v.author || OWNER_NAME,
            pubTs: Number(v.created || 0), play: Number(v.play || 0),
          }))
        } catch {}
      }
    }
    if (!videos.length) {
      const bvids = [...new Set((html.match(/BV[a-zA-Z0-9]{10}/g) || []))]
      if (bvids.length) {
        for (const bvid of bvids.slice(0, 5)) {
          try {
            const vi = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, { headers: makeHeaders() }).then(r => r.json())
            if (vi?.code === 0 && vi.data?.mid === Number(OWNER_MID)) {
              videos.push({
                type: 'video', bvid, aid: String(vi.data.aid),
                title: vi.data.title || '', upMid: vi.data.mid, upName: vi.data.owner?.name || '',
                pubTs: vi.data.pubdate || 0, play: vi.data.stat?.view || 0,
              })
            }
          } catch {}
          await delay(300)
        }
      }
    }
    if (videos.length) { console.log(`   Space HTML ✅ ${videos.length} 条视频`); return videos }
    console.log(`   Space HTML: 没找到视频`)
  } catch (e) { console.log(`   Space HTML: ${e.message}`) }

  console.log(`   方案3: Space arc 多账号 + 限流重试...`)
  const accs = tryLoadAllCreds()
  if (!accs.length) throw new Error(`无可用账号`)
  accs.sort((a, b) => (a.id === 'main' || a.role === 'main' ? -1 : 1))

  for (const acc of accs) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) { console.log(`   Space arc [${acc.id}] 第${attempt+1}次重试，等10s...`); await delay(10000) }
        const sd = decodeURIComponent(acc.sessdata || '')
        const bj = acc.bili_jct || acc.biliJct || ''
        const bv = acc.buvid3 || ''
        const cookie = `SESSDATA=${sd}; bili_jct=${bj}; buvid3=${bv}`
        const hdrs = {
          'user-agent': UA,
          'referer': `https://space.bilibili.com/${OWNER_MID}/video`,
          'cookie': cookie,
          'accept': 'application/json, text/plain, */*',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'sec-ch-ua': '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
          'sec-ch-ua-mobile': '?0',
          'sec-ch-ua-platform': '"Windows"',
          'sec-fetch-dest': 'empty',
          'sec-fetch-mode': 'cors',
          'sec-fetch-site': 'same-site',
          'origin': 'https://space.bilibili.com',
        }
        const r = await fetch(`https://api.bilibili.com/x/space/arc/search?mid=${OWNER_MID}&ps=5&pn=1&keyword=&order=pubdate`, { headers: hdrs })
        const text = await r.text()
        let j; try { j = JSON.parse(text) } catch { throw new Error(`HTTP ${r.status} 反爬`) }
        if (j?.code === -799) { console.log(`   Space arc [${acc.id}]: 限流(-799)`); continue }
        if (j?.code !== 0) { console.log(`   Space arc [${acc.id}]: code=${j.code}`); break }
        const vlist = j?.data?.list?.vlist || []
        const out = vlist.filter(v => v.bvid && v.aid).map(v => ({
          type: 'video',
          bvid: v.bvid, aid: String(v.aid),
          title: String(v.title || '').replace(/<[^>]+>/g, ''),
          upMid: OWNER_MID, upName: v.author || OWNER_NAME,
          pubTs: Number(v.created || 0), play: Number(v.play || 0),
        }))
        if (out.length) { console.log(`   Space arc [${acc.id}] ✅ ${out.length} 条视频`); return out }
        break
      } catch (e) {
        console.log(`   Space arc [${acc.id}]: ${e.message} (attempt ${attempt+1}/3)`)
        if (attempt >= 2) break
      }
    }
    await delay(1500)
  }
  throw new Error(`所有方式都没拿到视频`)
}

async function runDailyCoinToOwner() {
  if (!OWNER_MID) {
    console.log(`   [daily-coin] ⚠️ OWNER_MID 未配置，跳过投币。请在 config.json 设置 bili.ownerMid`)
    return
  }
  const today = new Date().toISOString().slice(0, 10)
  const last = readJson(COIN_CHECK_FILE, {})
  if (last.date === today) {
    if (last.exitCode === 0 || last.bvid) return
    if (last.skip) console.log(`   [daily-coin] 今日曾因 ${last.skip} 跳过，重试中...`)
  }

  let botAccountId = ''
  try {
    const a = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'))
    const list = Array.isArray(a.accounts) ? a.accounts : []
    const botAcc = list.find(x => x.role === 'bot' || x.id === 'bot')
    if (botAcc) botAccountId = botAcc.id
    else if (list.length > 0) botAccountId = list[0].id
  } catch {}

  console.log(`\n🪙 === 每日给主人投一个硬币 (${today}) ===${botAccountId ? ` · 账号=${botAccountId}` : ''}`)

  const configCoinBvid = String(mainCfg.bili?.coinBvid || mainCfg.bili?.coin_bvid || '').trim()
  if (configCoinBvid) {
    try {
      const vi = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${configCoinBvid}`, { headers: makeHeaders() }).then(r => r.json())
      if (vi?.code === 0) {
        console.log(`   📌 使用 config 固定 BV=${configCoinBvid} 投币目标: ${vi.data.title}`)
        runCoin(vi.data.aid, configCoinBvid, vi.data.title)
        return
      } else {
        console.log(`   config coinBvid=${configCoinBvid} 无效 (code=${vi?.code})`)
      }
    } catch (e) {
      console.log(`   config coinBvid 查询失败: ${e.message}`)
    }
  }

  let ownerVideos = []
  try {
    const items = await fetchOwnerFeed()
    ownerVideos = items.filter(v => v.type === 'video' && v.aid && v.bvid)
    console.log(`   动态 feed: ${items.length} 条 → 视频 ${ownerVideos.length} 条`)
  } catch (e) {
    console.log(`   [daily-coin] 拉主人动态失败: ${e.message}`)
  }

  if (!ownerVideos.length) {
    console.log(`   动态里没有视频，尝试从主人 Space 投稿列表拉...`)
    try {
      ownerVideos = await fetchOwnerSpaceVideos()
      console.log(`   Space 投稿: ${ownerVideos.length} 条视频`)
    } catch (e) {
      console.log(`   [daily-coin] Space 投稿也失败: ${e.message}`)
    }
  }

  if (!ownerVideos.length) {
    console.log(`   [daily-coin] 主人暂无视频可投币，跳过。提示: 可在 config.json 设置 bili.coinBvid 固定投币目标`)
    writeJson(COIN_CHECK_FILE, { date: today, skip: 'no-video' })
    return
  }

  ownerVideos.sort((a, b) => b.pubTs - a.pubTs)
  const pick = ownerVideos[0]
  console.log(`   目标: ${pick.title?.slice(0, 40) || '(无标题)'} BV=${pick.bvid} aid=${pick.aid}`)
  runCoin(pick.aid, pick.bvid, pick.title)
}

async function runCoin(aid, bvid, title) {
  const today = new Date().toISOString().slice(0, 10)
  let botAccountId = ''
  try {
    const a = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'))
    const list = Array.isArray(a.accounts) ? a.accounts : []
    const botAcc = list.find(x => x.role === 'bot' || x.id === 'bot')
    if (botAcc) botAccountId = botAcc.id
    else if (list.length > 0) botAccountId = list[0].id
  } catch {}

  const scriptsDir = path.join(process.cwd(), 'tools', 'commands')
  const coinArgs = [
    path.join(scriptsDir, 'coin.mjs'),
    '--aid', String(aid),
    '--bvid', bvid,
    '--multiply', '1',
    '--go',
  ]
  if (botAccountId) coinArgs.push('--accountId', botAccountId)
  console.log(`   coin 子进程启动: aid=${aid} bvid=${bvid} accountId=${botAccountId || '(默认)'}`)

  const result = await new Promise((resolve) => {
    const proc = spawn(process.execPath, coinArgs, {
      env: spawnEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: process.cwd(),
    })
    let out = ''
    proc.stdout.on('data', d => { out += d.toString(); process.stdout.write(`   > ${d}`) })
    proc.stderr.on('data', d => process.stderr.write(`   > ERR ${d}`))
    proc.on('close', (code) => resolve({ code, out }))
    proc.on('error', (err) => resolve({ code: -1, out: err.message }))
  })

  const ok = result.code === 0
  const alreadyCoined = result.out.includes('已投过币') || result.out.includes('34002') || result.out.includes('34008')

  if (alreadyCoined) {
    console.log(`   [daily-coin] 今天的币已经投过了 (或该视频已投)`)
  } else if (ok) {
    console.log(`   [daily-coin] ✅ 投币成功`)
  } else {
    console.log(`   [daily-coin] ⚠️ 投币异常 exit=${result.code}`)
  }

  writeJson(COIN_CHECK_FILE, { date: today, bvid, exitCode: result.code, ts: Date.now() })
  writeWhaleLog({
    kind: 'thought',
    event: 'daily-coin-to-owner',
    note: `每日给主人投币 ${bvid} ${ok ? '成功' : alreadyCoined ? '已投过' : '异常'}`.slice(0, 80),
    target: bvid,
  })
}

let rounds = 0

for (;;) {
  rounds++
  try {
    try { await runOwnerSelfCheck() } catch (e) { console.log(`   [self-check] err: ${e.message}`) }
    try { await runDailyFollowSync() } catch (e) { console.log(`   [follow-sync] err: ${e.message}`) }
    try { await runDailyCoinToOwner() } catch (e) { console.log(`   [daily-coin] err: ${e.message}`) }

    const feedItems = await fetchFeed().catch(e => { console.log(`  [${rounds}] feed err: ${e.message}`); return [] })
    const ownerItems = await fetchOwnerFeed().catch(e => { console.log(`  [${rounds}] owner feed err: ${e.message}`); return [] })

    const seenKeys = new Set()
    const allItems = []
    for (const x of filterItems(feedItems || [])) {
      const k = x.type === 'article' ? `art:${x.articleId}` : `vid:${x.bvid}`
      if (!seenKeys.has(k)) { seenKeys.add(k); allItems.push(x) }
    }
    for (const x of filterItems(ownerItems || [], true)) {
      const k = x.type === 'article' ? `art:${x.articleId}` : `vid:${x.bvid}`
      if (!seenKeys.has(k)) { seenKeys.add(k); allItems.push(x) }
    }

    const fresh = allItems.sort((a, b) => b.pubTs - a.pubTs)

    if (fresh.length > 0) {
      for (const v of fresh) {
        const key = v.type === 'article' ? `art:${v.articleId}` : `vid:${v.bvid}`
        if (processed.has(key)) continue
        processed.add(key)
        saveProcessed()

        const isOwner = OWNER_MID && String(v.upMid) === OWNER_MID
        const { msg, source } = await pickCommentMsg(v.title, isOwner)

        const ownerTag = isOwner ? ' [OWNER]' : ''
        const srcTag = v.type === 'article' ? '[ART]' : '[VIDEO]'
        const idLine = v.type === 'article'
          ? `   cv=${v.articleId} pub=${v.pubTs ? new Date(v.pubTs * 1000).toLocaleString('zh-CN', { hour12: false }) : '?'}`
          : `   BV=${v.bvid} aid=${v.aid} play=${v.play} pub=${v.pubTs ? new Date(v.pubTs * 1000).toLocaleString('zh-CN', { hour12: false }) : '?'}`
        console.log(`\n[NEW]${srcTag}${ownerTag} ${v.upName} | ${v.title.slice(0, 60)}`)
        console.log(idLine)
        writeWhaleLog({
          kind: 'thought',
          event: isOwner ? 'owner-update' : 'follow-update',
          note: `发现${isOwner ? '主人' : '关注'}更新 ${v.upName} ${v.title || ''}`.slice(0, 80),
          target: v.type === 'article' ? `cv${v.articleId}` : v.bvid,
        })

        await runArchiveActions(v)
        await runDanmu(v)
        await new Promise(s => setTimeout(s, 2000))

        if (NO_COMMENT) {
          console.log(`   [SKIP] --no-comment 养号模式，不发评论`)
        } else {
          const aid = getActiveAccountId()
          if (!canComment(aid)) {
            console.log(`   [SKIP] 账号(${aid})保护：今日已被控，停发评论`)
          } else if (probeModeOn() && isOwner) {
            console.log(`   [SKIP] 探针模式：主人视频评论暂停（三连/弹幕照跑）`)
          } else if (probeModeOn() && probeUsed(aid) >= PROBE_DAILY_LIMIT) {
            console.log(`   [SKIP] 探针模式：今日探针 ${PROBE_DAILY_LIMIT}/${PROBE_DAILY_LIMIT} 已用完，主动评论暂停（明日恢复）`)
          } else {
            writeGuard(aid, { attempts: (readGuard(aid).attempts || 0) + 1 })
            console.log(`   comment(${source}): ${msg}`)
            const r = await runCommentTask(msg, v)
            const fakeSuccess = r.exitCode === 7
            const ok = r.exitCode === 0
            const loggedOut = r.exitCode === 8
            if (ok) {
              console.log(`   [OK] 已抢占前排`)
              writeGuard(aid, { success: true, blocked: false })
              if (probeModeOn()) {
                markProbe(aid)
                console.log(`   [PROBE] ✅ 探针真成功（匿名可见）→ 风控可能已松开，可考虑关闭探针模式恢复正常评论`)
              }
            } else if (fakeSuccess) {
              console.log(`   [RISK] 假成功/仅自己可见 (exit=7) → B站风控吞了`)
              writeGuard(aid, { blocked: true })
              console.log(`   [GUARD] 账号(${aid})触发熔断：今日停止所有评论，明日自动恢复`)
              if (probeModeOn()) {
                markProbe(aid)
                console.log(`   [PROBE] 今日探针仍被吞（${probeUsed(aid)}/${PROBE_DAILY_LIMIT}），明日再探`)
              }
            } else if (loggedOut) {
              console.log(`   [SKIP] 账号(${aid})未登录（Cookie 失效）→ 本次不计入熔断，请到 Web UI 重新登录`)
              writeGuard(aid, { attempts: Math.max(0, (readGuard(aid).attempts || 0) - 1) })
            } else {
              console.log(`   [WARN] 评论可能失败，exit=${r.exitCode} → 累计失败`)
              if (r.exitCode === 9) console.log(`   [WARN] exit 9 = 已发出但公开列表不可达（IP 限流/网络），非假成功；计入普通失败`)
              const g = readGuard(aid)
              if ((g.attempts || 0) >= 3) {
                writeGuard(aid, { blocked: true })
                console.log(`   [GUARD] 账号(${aid})连续3次失败触发熔断：今日停评`)
              }
            }
            const bvCode = (r.out.match(/code=(-?\d+)/) || [])[1] || ''
            const bvMsg = (r.out.match(/message=([^\n]+)/) || [])[1] || ''
            const verifiedState = (r.out.match(/\[state-check\] state=(-?\d+)/) || [])[1] || ''
            // 限额拦截判定：拒绝发送字样 或 gate 拒绝的退出码 2。不能只找"限额闸"
            // ——comment.mjs 检查通过也打印该标签，曾把真实成功全误标（已改名"限额检查"）
            const quotaHit = r.exitCode === 2 || r.out.includes('拒绝发送') || r.out.includes('限额闸')
            writeWhaleLog({
              kind: 'comment',
              account: aid,
              note: `评论(${source}) "${msg.slice(0, 30)}" → ${v.upName || ''}`.slice(0, 80),
              target: v.type === 'article' ? `cv${v.articleId}` : v.bvid,
              success: ok,
              fakeSuccess: fakeSuccess,
              verifiedState: verifiedState ? Number(verifiedState) : null,
              exitCode: r.exitCode,
              bvCode: bvCode ? Number(bvCode) : null,
              bvMessage: bvMsg || null,
              quotaBlocked: quotaHit || false,
            })
          }

        const postCommentDelay = 120000 + Math.floor(Math.random() * 180000)
        console.log(`   [throttle] 抢楼评论后冷却 ${Math.round(postCommentDelay/1000)}s 再继续`)
        await new Promise(s => setTimeout(s, postCommentDelay))
      }
      }
    } else {
      const newestPub = allItems[0]?.pubTs || 0
      const timeStr = newestPub ? new Date(newestPub * 1000).toLocaleString('zh-CN', { hour12: false }) : '?'
      const ownerCount = ownerItems?.length || 0
      if (!QUIET) console.log(`  [${rounds}] ${new Date().toLocaleTimeString('zh-CN', { hour12: false })} no-new (latest=${timeStr}, ownerFeed=${ownerCount}, processed=${processed.size})`)
      if (rounds % 3 === 0) {
        try { await runIdleActivity() } catch (e) { console.log(`   [idle] err: ${e.message}`) }
      }
    }
  } catch (e) {
    console.log(`  [${rounds}] poll failed: ${e.message} (continue)`)
  }

  await new Promise(s => setTimeout(s, INTERVAL * 1000))
}