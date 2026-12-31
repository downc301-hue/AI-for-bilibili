import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { PATHS } from './config.mjs'
import { chat } from './doubao-client.mjs'
import { searchVideos, browseFavorites, searchFanWorks } from '../tools/lib/watch.mjs'
import { sendCommentViaBrowser, parseVerifiedState, checkPublic } from '../tools/lib/bsk-comment.mjs'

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
  // 仅保留全角括号 + 常见字符的经典款（匹配 B站海量真实用户用法，生僻 Unicode 已删）
  '（⌒▽⌒）', '（≧∇≦）', '（´･ω･`）', '(´；ω；`)',
  '（；￣ェ￣）', '（´∀`）', '(｡•́︿•̀｡)',
]

function pickKaomoji() {
  return KAOMOJI_POOL[Math.floor(Math.random() * KAOMOJI_POOL.length)]
}

// 探针专用：纯文字。去掉 @、颜文字、emoji 和装饰符号（保留中日韩文字与常规标点）
function stripPlainDecorations(text) {
  let s = String(text || '').replace(/@\S+/g, '')
  for (const k of KAOMOJI_POOL) s = s.split(k).join('')
  s = s.replace(/\p{Extended_Pictographic}/gu, '')
  s = s.replace(/[（(][^）)]{0,12}[）)]/g, (m) => /\u4e00-\u9fa5/.test(m) ? m : '')
  s = s.replace(/[^\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7afa-zA-Z0-9，。！？、；：,.!?~～…—（）()《》〈〉【】「」『』·“”‘’\s%+\-*/#]/g, '')
  return s.replace(/\s{2,}/g, ' ').trim()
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
const TASK_LOCK_FILE = path.join(DATA_DIR, 'task-running.json')
const TASK_LOCK_MAX_MS = 40 * 60 * 1000 // 锁最长存活 40 分钟，防止任务崩溃留下死锁

function getActiveAccountId() {
  try {
    const a = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'))
    return a.activeId || a.defaultId || 'default'
  } catch { return 'default' }
}

// 任务执行中？任务期间冻结节奏评论，避免守望跟着 activeId 串到任务账号上（2026-11-27 12:05 串号踩坑）
function isTaskRunning() {
  try {
    const j = JSON.parse(fs.readFileSync(TASK_LOCK_FILE, 'utf8'))
    const age = Date.now() - Number(j.startedAt || 0)
    if (age < TASK_LOCK_MAX_MS) return j
    // 过期锁：清掉
    try { fs.unlinkSync(TASK_LOCK_FILE) } catch {}
    return null
  } catch { return null }
}

function getToday() { return new Date().toISOString().slice(0, 10) }

// 真实被吞（exit 7）后的冷却期：24 小时内不再试探（2026-11-13 主人调整，原为 48 小时）
const GUARD_COOLDOWN_MS = 24 * 3600 * 1000

function loadGuardMap() {
  const m = readJson(COMMENT_GUARD_FILE, {}) || {}
  const today = getToday()
  let mutated = false
  for (const [aid, g] of Object.entries(m)) {
    if (g.date !== today) {
      const prevBlocked = g.blocked === true
      const prevDate = g.date || '?'
      const lastFailAt = Number(g.lastFailAt || 0)
      const remain = lastFailAt ? GUARD_COOLDOWN_MS - (Date.now() - lastFailAt) : 0
      g.date = today
      g.attempts = 0
      g.success = false
      if (prevBlocked && remain > 0) {
        // 冷却未满：继续停发，不送试探子弹
        g.blocked = true
        g.probeToday = false
        console.log(`\n   [guard] 账号(${aid}) 上次被吞后冷却中（还剩 ${(remain / 3600000).toFixed(1)} 小时），今日不评论`)
      } else {
        g.blocked = false
        // 处罚解除 OR 静默期解除 当天只放 1 条纯文字探针
        const pauseJustEnded = g.pauseUntil && g.pauseUntil < today
        g.probeToday = prevBlocked || pauseJustEnded
        if (pauseJustEnded) {
          // 静默期解除 → 写 unfreezeDate，接下来 2 天也强制纯文字（共 3 天缓冲）
          g.unfreezeDate = today
          g.unfreezeBufferDays = 3
          console.log(`\n   [guard] 账号(${aid}) 静默养号期(${g.pauseUntil})已过 → 启动 3 天解封缓冲（纯文字，每日限 2 条）`)
        }
        if (prevBlocked) console.log(`\n   [guard] 账号(${aid}) 冷却结束（上次被吞 ${prevDate}），今日仅放 1 条纯文字探针`)
      }
      mutated = true
    }
  }
  if (mutated) writeJson(COMMENT_GUARD_FILE, m)
  // 冷却到期即时解锁：不等跨日重算（2026-11-12 主人定，探针限 09:00 后放行）
  for (const [aid, g] of Object.entries(m)) {
    if (g.date !== today || g.blocked !== true) continue
    const lastFailAt = Number(g.lastFailAt || 0)
    if (lastFailAt && Date.now() - lastFailAt >= GUARD_COOLDOWN_MS) {
      g.blocked = false
      g.probeToday = true
      mutated = true
      console.log(`\n   [guard] 账号(${aid}) 冷却已满 ${GUARD_COOLDOWN_MS / 3600000} 小时，解除熔断（探针 09:00 后放行）`)
    }
  }
  // pauseUntil 过期即时解锁：不等跨日重算
  const bjToday = bjDate()
  for (const [aid, g] of Object.entries(m)) {
    if (!g.pauseUntil || g.pauseUntil >= bjToday) continue
    // pauseUntil 今天刚过期：清掉它，写 unfreezeDate 启动 3 天缓冲
    console.log(`\n   [guard] 账号(${aid}) 静默期(${g.pauseUntil})已过期 → 解除并设 3 天解封缓冲`)
    g.pauseUntil = null
    g.pauseReason = null
    g.probeToday = true
    g.unfreezeDate = bjToday
    g.unfreezeBufferDays = 3
    mutated = true
  }
  // 解封缓冲期强制纯文字：每次加载都校验，重启/跨日都生效（不然旧代码跨完日、
  // 再重启新代码时 probeToday 已被置 false，缓冲形同虚设 —— 2026-11-27 踩坑）
  for (const [aid, g] of Object.entries(m)) {
    if (!g.unfreezeDate) continue
    const dp = daysBetween(g.unfreezeDate, today)
    if (dp < (g.unfreezeBufferDays || 3)) {
      if (g.probeToday !== true) {
        g.probeToday = true
        mutated = true
        console.log(`\n   [guard] 账号(${aid}) 解封缓冲第 ${dp + 1}/${g.unfreezeBufferDays || 3} 天 → 强制纯文字，每日限 2 条`)
      }
    } else {
      // 缓冲期满：清标记，恢复正常节奏
      g.unfreezeDate = null
      g.unfreezeBufferDays = null
      g.probeToday = false
      mutated = true
      console.log(`\n   [guard] 账号(${aid}) 解封缓冲期满 → 恢复正常节奏`)
    }
  }
  if (mutated) writeJson(COMMENT_GUARD_FILE, m)
  return m
}

// 北京时间小时（0-23），用于探针放行窗口判断
function bjHour() {
  return new Date(Date.now() + 8 * 3600 * 1000).getUTCHours()
}

// 北京日期（YYYY-MM-DD），用于静默养号期判断
function bjDate() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

// 两个 YYYY-MM-DD 字符串之间相差的天数（整数，含当天算 0）
function daysBetween(a, b) {
  if (!a || !b) return 999
  const da = new Date(a + 'T00:00:00+08:00').getTime()
  const db = new Date(b + 'T00:00:00+08:00').getTime()
  return Math.floor((db - da) / (24 * 3600 * 1000))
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
  // 静默养号期（2026-11-18 小号连续 5 条影子屏蔽，停评论 14 天）
  if (g.pauseUntil && g.pauseUntil >= bjDate()) {
    console.log(`   [GUARD] 账号(${aid}) 静默养号中（至 ${g.pauseUntil}），跳过评论`)
    return false
  }
  if (g.blocked) {
    console.log(`   [GUARD] 账号(${aid})今日评论已熔断，跳过（被控 ${g.attempts} 次）`)
    return false
  }
  if (g.probeToday) {
    // 解封缓冲期（unfreezeDate）每日限 2 条；普通熔断探针限 1 条
    const probeLimit = g.unfreezeDate ? 2 : 1
    if ((g.attempts || 0) >= probeLimit) {
      console.log(`   [GUARD] 账号(${aid}) 今日探针已用完（限 ${probeLimit} 条），跳过`)
      return false
    }
  }
  // 探针只在 09:00 后放行，避免凌晨发评论像机器
  if (g.probeToday && bjHour() < 9) {
    console.log(`   [GUARD] 账号(${aid}) 探针未到放行时间（09:00 后），跳过`)
    return false
  }
  // 所有自主评论只在 09:00-22:00 之间发（2026-11-18：凌晨 00:0x 发评论是明显非人类特征）
  if (bjHour() < 9 || bjHour() >= 22) {
    console.log(`   [GUARD] 账号(${aid}) 不在人工活跃时段（09:00-22:00），跳过评论`)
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

// 探针自动毕业（2026-11-08 主人定）：第一条匿名可见的评论发出后，
// 自动关闭探针模式，恢复正常评论节奏。
function graduateProbeMode() {
  try {
    const cur = readJson(PROBE_MODE_FILE, {})
    if (cur.enabled === true) {
      writeJson(PROBE_MODE_FILE, { ...cur, enabled: false, graduatedAt: new Date().toISOString() })
      console.log(`   [PROBE] 🎓 探针验证通过，自动关闭探针模式，恢复正常评论节奏`)
      writeWhaleLog({ kind: 'thought', event: 'probe-graduated', note: '首条评论匿名可见，自动毕业，恢复正常评论' })
    }
  } catch (e) { console.log(`   [PROBE] 毕业写入失败: ${e.message}`) }
}

// ── 正常模式的评论节奏（2026-11-08 主人定）──────────────────────────────
// 节奏间隔/开始日期从 follow-config.json 现读（commentIntervalMin / commentStartDate），
// 改配置无需重启；未配置时默认 20 分钟。
const LAST_COMMENT_FILE = path.join(DATA_DIR, 'last-comment-at.json')
const COMMENTED_FILE = path.join(DATA_DIR, 'comment-processed.json')
const commented = new Set(readJson(COMMENTED_FILE, []))
let lastCommentAt = Number(readJson(LAST_COMMENT_FILE, { ts: 0 }).ts || 0)

function saveCommented() { writeJson(COMMENTED_FILE, [...commented].slice(-1000)) }
function commentKey(v) { return v.type === 'article' ? `art:${v.articleId}` : `vid:${v.bvid}` }
function touchLastComment() { lastCommentAt = Date.now(); writeJson(LAST_COMMENT_FILE, { ts: lastCommentAt }) }
function commentIntervalMs() {
  const min = Number(readFollowCfg().commentIntervalMin)
  return (Number.isFinite(min) && min > 0 ? Math.max(3, min) : 20) * 60 * 1000
}
function commentStartDate() {
  const s = String(readFollowCfg().commentStartDate || '').trim()
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''
}
// 浏览器跳过（exit 12，没发出去）后的重试等待：页面 hidden/窗口不在前台时不要白占 10 分钟槽位
const SKIP_RETRY_MS = 3 * 60 * 1000

// ── 颜文字/@ 自调节试探（2026-11-08 主人定）────────────────────────────
// 纯文字已恢复，但带颜文字/@ 的评论仍被风控。策略：
//   · 正常情况下 STYLE_PROB 概率带颜文字+@（共同关注UP），其余纯文字
//   · 若带装饰的评论被吞(exit 7)，当天降级为纯文字（styledCooldown），不熔断整账号
//   · 次日自动解除冷却，再试装饰型；纯文字评论被吞才触发账号级熔断
const STYLE_PROB = 0.4
const STYLED_STATE_FILE = path.join(DATA_DIR, 'styled-cooldown.json')
function styledCooldownToday() {
  const s = readJson(STYLED_STATE_FILE, {})
  return s.date === getToday() && s.cooldown === true
}
function setStyledCooldown(on) {
  writeJson(STYLED_STATE_FILE, { date: getToday(), cooldown: on })
}

// 拉取 bot 的关注列表（= 与主人的共同关注，因为 bot 镜像主人关注）。当天缓存。
let mutualMidsCache = null
let mutualMidsDate = ''
async function fetchMutualFollowMids() {
  const today = getToday()
  if (mutualMidsCache && mutualMidsDate === today) return mutualMidsCache
  const mids = new Set()
  for (let pn = 1; pn <= 10; pn++) {
    try {
      const r = await fetch(`https://api.bilibili.com/x/relation/followings?vmid=${SELF_MID}&ps=50&pn=${pn}&order=desc`, { headers: makeHeaders() })
      const j = await r.json()
      if (j?.code !== 0) break
      const list = j?.data?.list || []
      for (const u of list) mids.add(String(u.mid))
      if (list.length < 50) break
    } catch (e) { console.log(`   [mutual] pn=${pn} err: ${e.message}`); break }
    await new Promise(r => setTimeout(r, 400))
  }
  mutualMidsCache = mids
  mutualMidsDate = today
  console.log(`   [mutual] 共同关注 UP 数: ${mids.size}`)
  return mids
}

// ── 评论选片原则（2026-12-06 主人定）────────────────────────────────────
//   1) 只评论通过「关键词搜索」找到的视频，不再从关注流 / 热门池扫描凑上去评论
//   2) 只在「非热门 UP」下评论：粉丝数超阈值，或名字命中官方/军媒/新闻关键词，直接跳过
function readFollowCfg() {
  try { return readJson(CONFIG_FILE, {}) } catch { return {} }
}
function commentSearchKeywords() {
  const cfg = readFollowCfg()
  const list = Array.isArray(cfg.commentSearchKeywords) ? cfg.commentSearchKeywords.filter(Boolean) : []
  return list.length ? list : ['凡人修仙传 二创']
}
function hotUpFollowerLimit() {
  const cfg = readFollowCfg()
  const n = Number(cfg.hotUpFollowerLimit)
  return Number.isFinite(n) && n > 0 ? n : 1_000_000
}
// 官方 / 军媒 / 新闻 / 政务类账号名关键词，命中即视为热门/敏感，不评论
const ENTERPRISE_NAME_RE = /官方|新闻|日报|电视台|军号|央视|人民日报|新华社|共青团|网警|发布|政务|卫视|广播|电台|观察|环球|澎湃|界面/i
// 敏感话题过滤（2026-12-28 主人定：全面出击，但不动敏感话题）
// 标题/UP名命中政治、军事、国际、社会热点、灾难、医疗、金融、宗教、性别对立等直接跳过
const SENSITIVE_TITLE_RE = /政治|时政|党史|党政|政府|国务院|两会|选举|总统|首相|白宫|外交|国防|军事|军演|战争|战况|俄乌|乌克兰|俄罗斯|北约|巴以|以色列|巴勒斯坦|加沙|导弹|航母|战机|核武|台海|台湾|香港|新疆|西藏|南海|中美|中日|中俄|美俄|特朗普|拜登|普京|泽连斯基|疫情|新冠|疫苗|核酸|封控|抗议|示威|维权|上访|灾难|地震|洪水|台风|火灾|事故|遇难|伤亡|自杀|抑郁|犯罪|案件|凶杀|诈骗|毒品|赌博|传销|股票|股市|基金|理财|贷款|房价|楼市|通货膨胀|比特币|虚拟货币|炒币|医疗|医院|手术|癌症|偏方|宗教|基督教|佛教|伊斯兰|民族|种族|女权|男权|性别对立|擦边|色情|低俗|直播带货|带货|广告|推广|抽奖/i
function isSensitiveTopic(v) {
  const text = `${v?.title || ''} ${v?.upName || ''}`
  return SENSITIVE_TITLE_RE.test(text)
}
const followerCache = new Map() // mid -> { follower: number|null, at: number }
async function fetchUpFollower(mid) {
  const k = String(mid)
  const hit = followerCache.get(k)
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.follower
  let follower = null
  try {
    const r = await fetch(`https://api.bilibili.com/x/relation/stat?vmid=${k}`, { headers: makeHeaders() })
    const j = await r.json()
    if (j?.code === 0 && typeof j.data?.follower === 'number') follower = j.data.follower
  } catch {}
  followerCache.set(k, { follower, at: Date.now() })
  return follower
}
async function isHotUp(v) {
  if (!v) return false
  const name = String(v.upName || '')
  if (ENTERPRISE_NAME_RE.test(name)) return true
  const follower = v.upMid ? await fetchUpFollower(v.upMid) : null
  if (follower === null) return false // 查不到粉丝数时，不激进拦截，交给名字规则兜底
  return follower >= hotUpFollowerLimit()
}
// 只通过关键词搜索拉取可评论候选（带 upMid，用于查粉丝数）
// 2026-12-28：支持多关键词轮换（每轮随机抽几个词，按发布时间搜第 2~3 页，结果缓存 5 分钟），
// 过滤敏感话题；优先攒够 8 条 8 分钟以内的短视频，保证 10 分钟节奏跑得动
const commentSearchCache = new Map() // kw -> { at, list }
async function fetchCommentSearchCandidates() {
  const cfg = readFollowCfg()
  const maxDur = Number(cfg.commentMaxDurationSec) || 480
  const nowSec = Math.floor(Date.now() / 1000)
  const kws = commentSearchKeywords().slice().sort(() => Math.random() - 0.5)
  const out = []
  const seen = new Set()
  let searched = 0
  const shortCount = () => out.filter(v => v.durationSec > 0 && v.durationSec <= maxDur).length
  for (const kw of kws) {
    let list = null
    const hit = commentSearchCache.get(kw)
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) list = hit.list
    else {
      // 按发布时间搜第 2~3 页（约 30~90 分钟前发布），避开刚发几分钟的「抢首评」观感
      const page = 2 + Math.floor(Math.random() * 2)
      list = await searchVideos(kw, page, 'pubdate').catch(e => { console.log(`   [paced] search err(${kw}): ${e.message}`); return [] })
      commentSearchCache.set(kw, { at: Date.now(), list })
      searched++
      await new Promise(r => setTimeout(r, 600 + Math.random() * 600))
    }
    for (const v of list) {
      if (!v?.bvid || seen.has(v.bvid)) continue
      seen.add(v.bvid)
      const item = {
        type: 'video',
        bvid: v.bvid,
        aid: String(v.aid || ''),
        title: v.title || '',
        upMid: v.upMid || 0,
        upName: v.upName || '',
        pubTs: v.pubTs || 0,
        play: v.play || 0,
        durationSec: Number(v.durationSec || 0),
        keyword: kw,
      }
      if (OWNER_MID && String(item.upMid) === OWNER_MID) continue
      if (commented.has(commentKey(item))) continue
      if (isSensitiveTopic(item)) continue
      if (item.pubTs > 0) {
        const age = nowSec - item.pubTs
        if (age < 15 * 60 || age > 7 * 24 * 3600) continue  // 太新（<15分钟）或太旧（>7天）都不要
      }
      out.push(item)
    }
    if (shortCount() >= 8 && searched >= 2) break
    if (searched >= 6) break
  }
  return out
}

// 每日热门试探状态：每天最多 1 条「高粉但非官方」UP 的评论（2026-12-07 主人放宽）
const HOT_COMMENT_FILE = path.join(DATA_DIR, 'hot-comment-state.json')
function bjDateStr() { return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10) }
function hotCommentedToday() {
  const s = readJson(HOT_COMMENT_FILE, {})
  return s.date === bjDateStr() && s.done === true
}
function markHotCommentedToday() { writeJson(HOT_COMMENT_FILE, { date: bjDateStr(), done: true, ts: Date.now() }) }

// 评论选片：只评「关键词搜索」结果里的视频，官方/军媒/新闻/敏感话题永远跳过；
// 普通 UP 直接可评；高粉 UP（>= 阈值）算热门，每日最多 1 条试探。
// 优先挑 8 分钟以内的短视频（1.25x 看完 + 发评核验约 8 分钟，能贴合 10 分钟节奏）。
// 主人视频不在此评论（由 runOwnerSelfCheck 每日统一处理）
async function pickCommentTarget(followItems) {
  const cands = await fetchCommentSearchCandidates()
  const maxDur = Number(readFollowCfg().commentMaxDurationSec) || 480
  // 打乱顺序，避免每次都凑到搜索结果最顶部那条
  const shuffled = cands.slice().sort(() => Math.random() - 0.5)
  const isShort = v => v.durationSec > 0 && v.durationSec <= maxDur
  const pool = [...shuffled.filter(isShort), ...shuffled.filter(v => !isShort(v))]
  const limit = Math.min(pool.length, 8)
  for (let i = 0; i < limit; i++) {
    const v = pool[i]
    // 官方/军媒/新闻/政务：内容敏感，永远跳过（不做热门试探）
    if (ENTERPRISE_NAME_RE.test(String(v.upName || ''))) {
      console.log(`   [paced] 跳过官方/敏感 UP：${v.upName || '?'}（关键词:${v.keyword}）`)
      continue
    }
    // 高粉 UP 算热门：每日最多 1 条；查不到粉丝数时不激进拦截
    const follower = v.upMid ? await fetchUpFollower(v.upMid) : null
    const hot = follower !== null && follower >= hotUpFollowerLimit()
    if (hot) {
      if (hotCommentedToday()) {
        console.log(`   [paced] 跳过热门 UP（今日热门已试 1 条）：${v.upName || '?'}（粉丝 ${follower}）`)
        continue
      }
      console.log(`   [paced] 热门试探（今日第 1 条）：${v.upName || '?'}（粉丝 ${follower}）`)
      markHotCommentedToday()
      return { video: v, source: 'search-hot' }
    }
    return { video: v, source: isShort(v) ? 'search-short' : 'search' }
  }
  console.log(`   [paced] 搜索结果里没有合适目标（候选 ${pool.length}）`)
  return null
}

// 执行一次节奏评论：选片 → 生成（共同关注可@主人+颜文字）→ 发送 → 熔断处理
async function pacedComment(followItems) {
  const aid = getActiveAccountId()
  const lock = isTaskRunning()
  if (lock) {
    console.log(`   [PACED] 任务「${lock.name}」执行中（账号=${lock.accountId}），本轮冻结节奏评论，避免串号`)
    return
  }
  if (probeModeOn()) return          // 探针模式不跑节奏评论
  if (!canComment(aid)) return
  const startDate = commentStartDate()
  if (startDate && bjDate() < startDate) return   // 尚未到开始日期（如明天才全面出击）
  if (Date.now() - lastCommentAt < commentIntervalMs()) return

  const target = await pickCommentTarget(followItems)
  if (!target) { console.log(`   [paced] 暂无合适目标（搜索结果里没有非热门 UP 可评视频）`); return }

  const v = target.video
  const key = commentKey(v)
  commented.add(key)
  saveCommented()
  touchLastComment()

  const mutualMids = await fetchMutualFollowMids()
  const canAt = mutualMids.has(String(v.upMid))
  // 自调节：冷却期或探针日强制纯文字；否则按 STYLE_PROB 概率试装饰型（颜文字+@）
  const cooldown = styledCooldownToday()
  const probeOnly = readGuard(aid).probeToday === true
  const useStyled = !cooldown && !probeOnly && Math.random() < STYLE_PROB
  const { msg, source } = await pickCommentMsg(v.title, false, !useStyled, canAt)
  const styleTag = useStyled ? 'styled' : 'plain'

  console.log(`\n[PACED:${target.source}] ${v.upName} | ${(v.title || '').slice(0, 60)}`)
  console.log(`   BV=${v.bvid} aid=${v.aid} play=${v.play} mutual-follow=${canAt} style=${styleTag}${cooldown ? '(cooldown)' : ''}${probeOnly ? '(probe)' : ''}`)
  console.log(`   comment(${source}): ${msg}`)

  // 真正发出去了才计一次尝试（登录态失效会在下面回退）
  writeGuard(aid, { attempts: (readGuard(aid).attempts || 0) + 1 })

  const r = await runCommentTask(msg, v, { noMeme: probeOnly })
  const ok = r.exitCode === 0
  const fakeSuccess = r.exitCode === 7
  const loggedOut = r.exitCode === 8
  if (ok) {
    console.log(`   [OK] 节奏评论已发`)
    writeGuard(aid, { success: true, blocked: false })
    if (useStyled) { console.log(`   [STYLE] ✅ 装饰型评论公开，保持试探`) }
  } else if (fakeSuccess) {
    if (useStyled) {
      // 装饰型被吞：当天降级纯文字，不熔断整账号（明天再试）
      console.log(`   [RISK] 装饰型评论被吞(exit=7) → 今日降级纯文字，不熔断账号`)
      setStyledCooldown(true)
      writeGuard(aid, { lastFailAt: Date.now() })   // 只记时间，不置 blocked
    } else {
      console.log(`   [RISK] 纯文字评论也被吞(exit=7) → B站风控`)
      writeGuard(aid, { blocked: true, lastFailAt: Date.now() })
      console.log(`   [GUARD] 账号(${aid})触发熔断：停发 ${GUARD_COOLDOWN_MS / 3600000} 小时，冷却结束当天只放 1 条纯文字探针`)
    }
  } else if (loggedOut) {
    console.log(`   [SKIP] 账号(${aid})未登录（Cookie 失效）→ 不计入熔断`)
    writeGuard(aid, { attempts: Math.max(0, (readGuard(aid).attempts || 0) - 1) })
  } else if (r.exitCode === 12) {
    const hiddenSkip = /browser-hidden-skip/.test(r.out)
    console.log(`   [SKIP] ${hiddenSkip ? '页面hidden，未硬试（3 分钟后重试）' : '浏览器传输不可用'}(exit=12)，跳过本次评论 → 不计入熔断`)
    writeGuard(aid, { attempts: Math.max(0, (readGuard(aid).attempts || 0) - 1) })
    // 没发出去：撤销目标占位（不标记已评）；页面 hidden 的跳过不占 10 分钟槽位，
    // 改成 3 分钟后到期，页面可见后能尽快补上（浏览器离线等其它 exit 12 仍按原 10 分钟节奏）
    if (commented.has(key)) { commented.delete(key); saveCommented() }
    if (hiddenSkip) {
      lastCommentAt = Math.max(0, Date.now() - commentIntervalMs() + SKIP_RETRY_MS)
      writeJson(LAST_COMMENT_FILE, { ts: lastCommentAt })
    }
  } else {
    console.log(`   [WARN] 评论可能失败/无法验证 exit=${r.exitCode} → 累计失败`)
    const g = readGuard(aid)
    if ((g.attempts || 0) >= 3) {
      writeGuard(aid, { blocked: true })
      console.log(`   [GUARD] 连续 3 次失败触发当日熔断（不设 48 小时冷却）`)
    }
  }
  const bvCode = (r.out.match(/code=(-?\d+)/) || [])[1] || ''
  const verifiedState = parseVerifiedState(r.out)
  // 落盘 rpid：影子评论事后无法用 reply/main 定位，只能拿 rpid 回查 reply/reply
  const rpid = (r.out.match(/rpid=(\d+)/) || [])[1] || ''
  writeWhaleLog({
    kind: 'comment', account: aid,
    note: `节奏评论(${target.source}/${source}/${styleTag}) "${msg.slice(0, 30)}" → ${v.upName || ''}`.slice(0, 80),
    target: v.bvid, success: ok, fakeSuccess,
    skipped: r.exitCode === 12,
    verifiedState,
    exitCode: r.exitCode,
    bvCode: bvCode ? Number(bvCode) : null,
    rpid: rpid || null,
    styled: useStyled,
  })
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

// ── 评论 shadow 延迟复核（2026-12-18）───────────────────────────────────
// 现象：刚点发布 ~10s 时匿名列表还没刷新，checkPublic 返回 shadow → exit 7 →
// 日记记成「风控吞了」并触发装饰型冷却/熔断；过一会儿评论其实公开可见。
// 补救：发评后 1 分钟 ~ 3 小时内，每 4 分钟用匿名列表按 rpid 复核一次（最多 10 次）；
// 一旦确认公开，回写日记记录（改判成功）并撤销误判带来的熔断/冷却。
const RECHECK_MIN_AGE_MS = 60 * 1000
const RECHECK_MAX_AGE_MS = 3 * 3600 * 1000
const RECHECK_ATTEMPT_GAP_MS = 4 * 60 * 1000
const RECHECK_MAX_TRIES = 10
const RECHECK_FILE = path.join(DATA_DIR, 'comment-recheck-state.json')

const _aidCache = new Map()
async function resolveAidCached(bvid) {
  if (_aidCache.has(bvid)) return _aidCache.get(bvid)
  try {
    const j = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
    }).then(r => r.json())
    const aid = j?.code === 0 ? String(j.data?.aid || '') : ''
    if (aid) _aidCache.set(bvid, aid)
    return aid
  } catch { return '' }
}

function undoFalseShadow(fx) {
  const aid = fx.account || ''
  if (!aid) return
  try {
    const m = readJson(COMMENT_GUARD_FILE, {})
    const g = m[aid]
    if (g && g.success === false) {
      const failTs = Number(g.lastFailAt || 0)
      const entryTs = new Date(fx.at || 0).getTime()
      // 只有这条误判就是最近一次失败操作（时间对得上）才撤销，避免清掉真正的风控熔断
      if (!failTs || Math.abs(failTs - entryTs) <= 5 * 60 * 1000) {
        g.blocked = false
        g.success = true
        g.lastFailAt = 0
        g.note = `评论 rpid=${fx.rpid} 复核公开可见，已撤销误判熔断`
        m[aid] = g
        writeJson(COMMENT_GUARD_FILE, m)
        console.log(`   [recheck] 已撤销账号(${aid})的误判熔断`)
      }
    }
    if (fx.styled && styledCooldownToday()) {
      setStyledCooldown(false)
      console.log(`   [recheck] 已撤销今日装饰型评论冷却`)
    }
  } catch (e) { console.log(`   [recheck] 撤销误判失败: ${e.message}`) }
}

async function runPendingCommentRechecks() {
  let entries
  try {
    entries = fs.readFileSync(PATHS.whaleLogFile, 'utf8').split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l) } catch { return null } })
  } catch { return }
  const state = readJson(RECHECK_FILE, {})
  const now = Date.now()
  const fixes = []
  for (const e of entries) {
    if (!e || e.kind !== 'comment') continue
    if (e.fakeSuccess !== true) continue
    if (e.recheck && e.recheck.visible === true) continue
    const rpid = String(e.rpid || '')
    if (!rpid) continue
    const target = String(e.target || '')
    const isCv = /^cv\d+$/.test(target)
    const isBv = /^BV/i.test(target)
    if (!isCv && !isBv) continue
    const age = now - new Date(e.at || 0).getTime()
    if (age < RECHECK_MIN_AGE_MS || age > RECHECK_MAX_AGE_MS) continue
    const st = state[rpid] || { tries: 0, lastAt: 0 }
    if (st.tries >= RECHECK_MAX_TRIES) continue
    if (st.lastAt && now - st.lastAt < RECHECK_ATTEMPT_GAP_MS) continue
    const aid = isCv ? target.slice(2) : await resolveAidCached(target)
    if (!aid) continue
    const status = await checkPublic(aid, rpid, '', '', isCv ? 12 : 1)
    st.tries = (st.tries || 0) + 1
    st.lastAt = now
    if (status === 'visible') {
      fixes.push({ at: e.at, rpid, target, account: e.account || '', styled: e.styled === true })
      state[rpid] = { ...st, resolved: true }
      console.log(`   [recheck] ✅ rpid=${rpid} ${target} 公开可见 → 更正原「被吞」判定`)
    } else {
      state[rpid] = st
      if (st.tries === 1) console.log(`   [recheck] rpid=${rpid} ${target} 暂未查到（${status}），稍后再查`)
    }
    await new Promise(r => setTimeout(r, 500))
  }
  writeJson(RECHECK_FILE, state)
  if (!fixes.length) return
  // 复核确认可见：回写 whale-log（重新读最新内容按 at+rpid 匹配，缩小并发追加丢行风险）
  try {
    const lines = fs.readFileSync(PATHS.whaleLogFile, 'utf8').split('\n').filter(Boolean)
    let applied = 0
    const out = lines.map(line => {
      let e
      try { e = JSON.parse(line) } catch { return line }
      // 同步更正过程摘要里的「核验=shadow」
      if (e.kind === 'thought' && e.event === 'browser-comment' && typeof e.note === 'string' && e.note.includes('核验=shadow')) {
        const th = fixes.find(f => e.note.includes(`rpid=${f.rpid}`))
        if (th) {
          e.note = e.note.replace('核验=shadow', '核验=shadow→recheck可见')
          return JSON.stringify(e)
        }
        return line
      }
      if (e.kind !== 'comment' || e.fakeSuccess !== true) return line
      const fx = fixes.find(f => f.at === e.at && String(e.rpid || '') === f.rpid)
      if (!fx) return line
      applied++
      e.success = true
      e.fakeSuccess = false
      e.verifiedState = 0
      e.exitCode = 0
      if ('bvCode' in e) e.bvCode = 0
      e.recheck = { at: new Date().toISOString(), visible: true, method: 'anon-reply-main' }
      return JSON.stringify(e)
    })
    if (applied) {
      const tmp = PATHS.whaleLogFile + '.tmp-recheck'
      fs.writeFileSync(tmp, out.join('\n') + '\n')
      fs.renameSync(tmp, PATHS.whaleLogFile)
    }
  } catch (err) { console.log(`   [recheck] 回写日记失败: ${err.message}`) }
  for (const fx of fixes) {
    undoFalseShadow(fx)
    writeWhaleLog({
      kind: 'thought', event: 'comment-recheck',
      note: `复核确认评论公开可见（已撤销误判「被吞」）rpid=${fx.rpid} → ${fx.target}`.slice(0, 120),
      target: fx.target,
    })
  }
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

async function generateAIComment(title, isOwner = false, plain = false, canAtOwner = false) {
  const ownerTag = `@${OWNER_NAME}`
  // 引流频率（2026-11-08 主人定）：
  //   · 共同关注的 UP（canAtOwner）：~60% 带 @主人（熟人作品下递话，自然）
  //   · 陌生第三方视频：~20% 带 @主人（低频引流，避免像 spam）
  //   · 主人本人视频 / 探针模式：不 @
  const withAt = !isOwner && !plain && (canAtOwner ? Math.random() < 0.6 : Math.random() < AT_PROB)
  const atInstruction = plain
    ? '不要 @ 任何人'
    : isOwner
      ? '不要 @ 任何人（这是 UP 主本人的视频）'
      : withAt
        ? `自然融入一次 ${ownerTag}（熟人作品下递话/引流），不要 @ 其他任何人`
        : '不要 @ 任何人，纯路人观众口吻'
  const styleLine = plain
    ? '- 句尾不要任何颜文字、emoji、括号表情或特殊符号，只写普通文字'
    : '- 句尾可带一个常见颜文字（（⌒▽⌒）（≧∇≦）（´･ω･`）任选一个，全角括号款）'
  // 各种评论风格轮换（2026-12-28 主人定：模拟手动发布各种评论）
  const STYLE_POOL = [
    '看完后的第一感受，口语化吐槽或感叹',
    '抓住视频里的一个小细节夸一夸',
    '像弹幕一样随口接一句梗，轻松调侃',
    '带点好奇心的提问或感慨',
    '真诚分享自己的相似经历或共鸣',
    '像安利给路人的语气，简短推荐',
  ]
  const styleHint = STYLE_POOL[Math.floor(Math.random() * STYLE_POOL.length)]
  const sys = `你是 B 站普通观众，看完视频随手写一条 20-50 字的短评。
- 紧扣视频标题，像真人随口一说，可以带点小情绪或小个性
- 这次的语气：${styleHint}
- ${atInstruction}
${styleLine}
- 禁止：换行、markdown、双引号、"前排/占位/沙发"这类灌水词、通用夸奖套话
- 禁止涉及：政治、军事、国际关系、历史、灾难事故、医疗、金融投资、宗教、民族、性别对立等敏感话题
- 不要营销号口吻，不要重复固定句式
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
      if (plain) {
        text = stripPlainDecorations(text)
        if (text.length < 15) continue
      } else if (withAt) {
        if (!text.includes(ownerTag)) {
          text = /@\S+/.test(text) ? text.replace(/@\S+/g, ownerTag) : text.trim() + ' ' + ownerTag
        }
      } else {
        text = text.replace(/@\S+\s*/g, '').trim()
      }
      if (!plain) {
        // 检测句尾是否已有颜文字（兼容全角/半角括号）
        const kaomojiInText = /[（(].*[）)]/.test(text.slice(-12))
        if (!kaomojiInText) text = text + ' ' + pickKaomoji()
      }
      return text
    } catch (e) {
      console.log(`   [AI-comment] err: ${e.message}`)
      return null
    }
  }
  console.log('   [AI-comment] 两次生成都没落在 20-50 字，降级模板')
  return null
}

// 模板降级路径也遵守 @ 规则：共同关注 UP 允许 @主人，其余按 20% 概率；探针模式强制纯文字
function maybeStripAt(msg, isOwner, plain = false, canAtOwner = false) {
  const ownerAt = `@${OWNER_NAME}`
  if (plain) return stripPlainDecorations(msg)
  if (isOwner) {
    return msg.replace(new RegExp(`${ownerAt}\\s*`, 'g'), '').replace(/\s{2,}/g, ' ').trim()
  }
  if (canAtOwner) {
    if (!msg.includes(ownerAt)) msg = msg.trim() + ' ' + ownerAt
    return msg
  }
  if (Math.random() >= AT_PROB) {
    return msg.replace(new RegExp(`${ownerAt}\\s*`, 'g'), '').replace(/\s{2,}/g, ' ').trim()
  }
  return msg
}

async function pickCommentMsg(title, isOwner = false, plain = false, canAtOwner = false) {
  // AI 短评优先；AI 失败才降级到关键词/兜底模板
  if (AI_COMMENT_PROB > 0 && Math.random() < AI_COMMENT_PROB) {
    const ai = await generateAIComment(title, isOwner, plain, canAtOwner)
    if (ai) return { msg: ai, source: 'ai' }
  }
  const matched = matchKeywords(title)
  if (matched) return { msg: maybeStripAt(matched, isOwner, plain, canAtOwner), source: 'keyword' }
  return { msg: maybeStripAt(pickFallbackTemplate(), isOwner, plain, canAtOwner), source: 'fallback' }
}

// 专栏评论：API 发评会被影子屏蔽，只能走浏览器；read/cv 页与视频页同用 bili-comments 组件
async function commentArticle(video) {
  const bcfg = mainCfg.browserComment || {}
  const audit = getActiveAccountId()
  if (DRY_RUN) { console.log('   [art-comment] DRY，跳过'); return }
  if (NO_COMMENT) { console.log('   [art-comment] 养号模式(--no-comment)，跳过'); return }
  if (probeModeOn()) { console.log('   [art-comment] 探针模式：专栏补评暂停（点赞/收藏/转发照跑）'); return }
  if (!bcfg.enabled) { console.log('   [art-comment] 浏览器评论未启用，跳过'); return }
  if (!cred.mid || String(cred.mid) !== String(bcfg.accountMid)) {
    console.log(`   [art-comment] 当前账号(${cred.mid}) 不是 Edge 登录账号(${bcfg.accountMid})，跳过`)
    return
  }
  if (isTaskRunning()) { console.log('   [art-comment] 有任务执行中，跳过避免串号'); return }
  if (!canComment(audit)) return
  // 专栏评论目前只有 self-check 会触发（≤3 篇/天），节流靠外层冷却；
  // 这里只保证不跟上一条评论挤在一起：间隔不够就短期等一下，不直接丢
  // （一旦被标记 processed，跳过的评论就永远补不上了）
  const intervalMs = commentIntervalMs()
  const gap = intervalMs - (Date.now() - lastCommentAt)
  if (gap > 0) {
    const waitMs = Math.min(gap, 180_000)
    console.log(`   [art-comment] 距上次评论不足 ${Math.round(intervalMs / 60000)}min，先等 ${Math.round(waitMs / 1000)}s`)
    await new Promise(s => setTimeout(s, waitMs))
  }
  const title = video.title || ''
  const { msg, source } = await pickCommentMsg(title, false, true, false)
  console.log(`   [art-comment] (${source}) ${msg}`)
  writeGuard(audit, { attempts: (readGuard(audit).attempts || 0) + 1 })

  const target = 'cv' + video.articleId
  const r = await sendCommentViaBrowser({
    bskPath: bcfg.bskPath || 'bsk',
    scope: bcfg.scope || 'doubao-bot',
    bvid: '',
    aid: video.articleId,
    url: `https://www.bilibili.com/read/cv${video.articleId}/`,
    replyType: 12,
    message: msg,
    botMid: String(bcfg.accountMid || cred.mid),
    watch: { enabled: false },
    onEvent: (ev) => {
      if (ev.stage === 'intent') {
        writeWhaleLog({
          kind: 'comment', phase: 'intent', account: audit,
          note: `发评意图(专栏) "${String(msg).slice(0, 40)}" → ${video.upName || ''}`.slice(0, 80),
          target, success: null, exitCode: null,
        })
      }
    },
  })
  const ok = r.code === 0
  writeWhaleLog({
    kind: 'comment',
    account: audit,
    note: `专栏评论 "${String(msg).slice(0, 50)}" → ${video.upName || ''}`.slice(0, 80),
    target,
    success: ok,
    fakeSuccess: r.code === 7,
    verifiedState: parseVerifiedState(r.out),
    exitCode: r.code,
    rpid: r.rpid || (String(r.out || '').match(/rpid=(\d+)/) || [])[1] || null,
  })
  if (ok) {
    console.log('   [OK] 专栏评论已发')
    touchLastComment()
    writeGuard(audit, { success: true, blocked: false })
  } else {
    console.log(`   [FAIL] 专栏评论 exit=${r.code} ${String(r.out).split('\n').filter(l => /browser-/.test(l)).slice(-2).join(' | ')}`.slice(0, 220))
  }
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
    const cvId = String(video.articleId)
    const target = 'cv' + cvId
    const sleep = (ms) => new Promise(s => setTimeout(s, ms))

    console.log(`   [archiver] 专栏 cv${cvId} 点赞 (${DRY_RUN ? 'DRY' : 'REAL'})`)
    const rLike = await runTool('like-article', ['--cv', cvId, flag])
    const okLike = rLike.out.includes('成功')
    console.log(`   ${okLike ? '[OK]' : rLike.out.includes('重复') || rLike.out.includes('65006') ? '[SKIP]' : '[FAIL]'} like`)
    writeWhaleLog({
      kind: 'tool_call',
      tool: 'like',
      note: `专栏点赞 ${video.upName || ''} ${video.title || ''}`.slice(0, 80),
      target,
      success: okLike,
    })
    await sleep(1500)

    console.log(`   [archiver] 专栏 cv${cvId} 收藏`)
    const rFav = await runTool('fav-article', ['--cv', cvId, flag])
    const okFav = rFav.out.includes('成功')
    console.log(`   ${okFav ? '[OK]' : rFav.out.includes('已收藏') ? '[SKIP]' : '[FAIL]'} fav`)
    writeWhaleLog({
      kind: 'tool_call',
      tool: 'fav',
      note: `专栏收藏 ${video.upName || ''} ${video.title || ''}`.slice(0, 80),
      target,
      success: okFav,
    })
    await sleep(1500)

    if (video.dynamicId) {
      console.log(`   [archiver] 专栏 cv${cvId} 转发动态 ${video.dynamicId}`)
      const rRepost = await runTool('repost-article', ['--dyn', video.dynamicId, '--cv', cvId, flag])
      const okRepost = rRepost.out.includes('转发成功')
      console.log(`   ${okRepost ? '[OK]' : '[FAIL]'} repost`)
      writeWhaleLog({
        kind: 'tool_call',
        tool: 'repost',
        note: `专栏转发 ${video.upName || ''} ${video.title || ''}`.slice(0, 80),
        target: `${target} dyn${video.dynamicId}`,
        success: okRepost,
      })
    } else {
      console.log(`   [SKIP] 拿不到专栏动态 id，跳过转发`)
    }
    await sleep(1500)

    await commentArticle(video)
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
        dynamicId: String(it?.id_str || ''),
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
        // 专栏转发要转的是发布时自动生成的动态，id 就在 feed 的 id_str 上
        dynamicId: String(it?.id_str || ''),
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

// 凡人修仙传二创（30 分钟缓存）：小号优先回复这类视频
let fanWorksCache = { at: 0, items: [] }
async function fetchFanWorks() {
  if (fanWorksCache.items.length && Date.now() - fanWorksCache.at < 30 * 60 * 1000) return fanWorksCache.items
  const list = await searchVideos('凡人修仙传 二创', 1)
  const items = list.map(v => ({
    type: 'video',
    bvid: v.bvid,
    aid: v.aid,
    title: v.title,
    upMid: 0,
    upName: v.upName || '二创',
    pubTs: v.pubTs || 0,
    play: v.play || 0,
  }))
  fanWorksCache = { at: Date.now(), items }
  return items
}

let idleCount = 0
async function runIdleActivity() {
  idleCount++
  const roll = Math.random()

  // 1) 从收藏点开追剧（真人等更新时也这么干）
  if (roll < 0.4) {
    console.log(`\n[IDLE #${idleCount}] 没人更新 ≫ 从收藏点开追剧`)
    const r = await browseFavorites({ budgetMs: 90_000, minSec: 20, maxSec: 60 })
      .catch(e => ({ visited: 0, error: e.message }))
    if (r.visited > 0) {
      await new Promise(s => setTimeout(s, 2000 + Math.random() * 3000))
      writeWhaleLog({
        kind: 'thought',
        event: 'idle-favorites',
        note: `空闲补位 #${idleCount} 收藏追剧 ${r.folder || ''}`.slice(0, 80),
      })
      return
    }
    console.log(`   [idle] 收藏追剧未完成（${r.error || '无视频'}），转热门`)
  } else if (roll < 0.7) {
    // 2) 日常多刷凡人修仙传二创，让 B 站多推这类视频
    console.log(`\n[IDLE #${idleCount}] 没人更新 ≫ 刷凡人修仙传二创`)
    const r = await searchFanWorks({ budgetMs: 90_000, minSec: 20, maxSec: 60 })
      .catch(e => ({ visited: 0, error: e.message }))
    if (r.visited > 0) {
      await new Promise(s => setTimeout(s, 2000 + Math.random() * 3000))
      writeWhaleLog({
        kind: 'thought',
        event: 'idle-fanwork',
        note: `空闲补位 #${idleCount} 凡人二创 ${r.visited} 个`.slice(0, 80),
      })
      return
    }
    console.log(`   [idle] 二创未完成（${r.error || '无视频'}），转热门`)
  }

  // 3) 热门三连 + 弹幕（保留原逻辑）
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
const COIN_LEDGER_FILE = path.join(DATA_DIR, 'coin-ledger.json')
const COIN_MAX_PER_VIDEO = 2   // B 站单视频投币上限
const COIN_SCAN_LIMIT = 5      // 每次最多现场核对 5 条，避免刷接口

// —— 投币名单 ——
// 结构: { updatedAt, ownerMid, videos: { "<bvid>": { aid, bvid, title, pubTs, multiply, state, coinedAt, lastCheckedAt, lastCode, lastMsg } }, lastRun }
// state: full(已投满2) / coined(已投1) / uncoined(未投) / blocked(禁止投币) / failed(投币失败) / unknown(未核对)
function loadCoinLedger() {
  const j = readJson(COIN_LEDGER_FILE, {})
  return {
    updatedAt: Number(j.updatedAt || 0),
    ownerMid: String(j.ownerMid || OWNER_MID || ''),
    videos: j.videos && typeof j.videos === 'object' ? j.videos : {},
    lastRun: j.lastRun || null,
  }
}
function saveCoinLedger(ledger) {
  ledger.updatedAt = Date.now()
  ledger.ownerMid = ledger.ownerMid || String(OWNER_MID || '')
  writeJson(COIN_LEDGER_FILE, ledger)
}
function mergeLedgerVideo(ledger, v) {
  const key = String(v.bvid)
  if (!key) return null
  const prev = ledger.videos[key] || {}
  const next = {
    aid: String(v.aid || prev.aid || ''),
    bvid: key,
    title: String(v.title || prev.title || ''),
    pubTs: Number(v.pubTs || prev.pubTs || 0),
    multiply: v.multiply != null ? Number(v.multiply) : (prev.multiply != null ? Number(prev.multiply) : null),
    state: v.state || prev.state || 'unknown',
    coinedAt: v.coinedAt ?? prev.coinedAt ?? null,
    lastCheckedAt: v.lastCheckedAt ?? prev.lastCheckedAt ?? null,
    lastCode: v.lastCode ?? prev.lastCode ?? null,
    lastMsg: v.lastMsg ?? prev.lastMsg ?? '',
  }
  ledger.videos[key] = next
  return next
}

function pickBotAccount() {
  try {
    const a = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'))
    const list = Array.isArray(a.accounts) ? a.accounts : []
    return list.find(x => x.role === 'bot' || x.id === 'bot') || list[0] || null
  } catch { return null }
}

// 用 bot 账号查"我给这个视频投了几枚币"：archive/coins → data.multiply
async function fetchOwnCoinCount(accountId, aid) {
  if (!aid) return null
  const acc = accountId
    ? (tryLoadAllCreds().find(x => String(x.id) === String(accountId)) || null)
    : pickBotAccount()
  if (!acc || !acc.sessdata) return null
  const sd = decodeURIComponent(acc.sessdata || '')
  const bj = acc.bili_jct || acc.biliJct || ''
  const bv = acc.buvid3 || ''
  const cookie = `SESSDATA=${sd}; bili_jct=${bj}; buvid3=${bv}`
  try {
    const r = await fetch(`https://api.bilibili.com/x/web-interface/archive/coins?aid=${aid}`, {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie },
    })
    const j = await r.json()
    if (j?.code !== 0) {
      console.log(`   [coin-check] aid=${aid} code=${j?.code} ${j?.message || ''}`)
      return null
    }
    return Number(j?.data?.multiply ?? 0)
  } catch (e) {
    console.log(`   [coin-check] aid=${aid} 查询失败: ${e.message}`)
    return null
  }
}

async function runOwnerSelfCheck() {
  if (!OWNER_MID) return
  const today = new Date().toISOString().slice(0, 10)
  const last = readJson(SELF_CHECK_FILE, {})
  if (last.date === today) { console.log(`   [self-check] 今天已经跑过，跳过`); return }

  console.log(`\n🔍 === 主人作品补三连（owner self-check） ===`)
  const nowSec = Math.floor(Date.now() / 1000)
  // 专栏只补最近 3 天新发布的，单轮最多 3 篇：避免首次启用时把历史几十篇一次性刷完
  const ARTICLE_FRESH_SEC = 3 * 24 * 3600
  const ARTICLE_MAX_PER_RUN = 3
  let allOwnerItems = []
  try {
    // type=video 会把专栏过滤掉，专栏要单独拉 type=article
    for (const feedType of ['video', 'article']) {
      for (let page = 1; page <= 3; page++) {
        const r = await fetch(`https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all?host_mid=${OWNER_MID}&type=${feedType}&page=${page}&timezone_offset=-480&platform=web`, { headers: makeHeaders() })
        const j = await r.json()
        if (j?.code !== 0) break
        const items = parseFeedItems(j?.data?.items || [])
        if (!items.length) break
        allOwnerItems.push(...items)
        await new Promise(s => setTimeout(s, 500))
      }
    }
  } catch (e) {
    console.log(`   [self-check] 拉主人动态失败: ${e.message}`)
    return
  }

  // 两条 feed 可能有重叠，按 cv/BV 去重
  const seenKeys = new Set()
  allOwnerItems = allOwnerItems.filter(v => {
    const k = v.type === 'article' ? `art:${v.articleId}` : `vid:${v.bvid}`
    if (seenKeys.has(k)) return false
    seenKeys.add(k)
    return true
  })

  let articleTaken = 0
  const needTriple = allOwnerItems.filter(v => {
    const key = v.type === 'article' ? `art:${v.articleId}` : `vid:${v.bvid}`
    if (processed.has(key)) return false
    if (v.type === 'article') {
      const ageSec = v.pubTs ? nowSec - Number(v.pubTs) : Infinity
      if (ageSec > ARTICLE_FRESH_SEC) {
        console.log(`   [self-check] 跳过旧专栏 cv${v.articleId}（发布已 ${Math.round(ageSec / 3600)}h）`)
        return false
      }
      if (articleTaken >= ARTICLE_MAX_PER_RUN) {
        console.log(`   [self-check] 本轮专栏已达上限 ${ARTICLE_MAX_PER_RUN}，cv${v.articleId} 留到下次`)
        return false
      }
      articleTaken++
    }
    return true
  })

  if (!needTriple.length) {
    console.log(`   [self-check] 主人的作品都三连过了 (共拉 ${allOwnerItems.length} 条)`)
    writeJson(SELF_CHECK_FILE, { date: today })
    return
  }

  console.log(`   [self-check] 拉到 ${allOwnerItems.length} 条主人作品，${needTriple.length} 条待处理（三连+评论）`)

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

    if (v.type === 'article') {
      // 专栏评论已在 runArchiveActions → commentArticle（浏览器通道）里做完；
      // 这里再走 runCommentTask 会拿空 bvid 去开视频页，必然失败
      console.log(`   [art-comment] 专栏评论已在浏览器通道处理，跳过 API 评论`)
      const artDelay = 60000 + Math.floor(Math.random() * 60000)
      console.log(`   [throttle] 专栏处理后冷却 ${Math.round(artDelay / 1000)}s 再继续`)
      await new Promise(s => setTimeout(s, artDelay))
      continue
    }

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
        commented.add(key)
        saveCommented()
        const ownerPlain = styledCooldownToday()   // 装饰型冷却期：主人视频也用纯文字
        const { msg, source } = await pickCommentMsg(v.title || '', true, ownerPlain)
        console.log(`   comment(${source}${ownerPlain ? '/plain' : ''}): ${msg}`)
        const r = await runCommentTask(msg, v)
        const ok = r.exitCode === 0
        const fakeSuccess = r.exitCode === 7
        const loggedOut = r.exitCode === 8
        if (ok) {
          console.log(`   [OK] 已发评论`)
          writeGuard(aid, { success: true, blocked: false })
        } else if (fakeSuccess) {
          if (!ownerPlain) {
            console.log(`   [RISK] 主人视频装饰型评论被吞(exit=7) → 今日降级纯文字，不熔断账号`)
            setStyledCooldown(true)
            writeGuard(aid, {})
          } else {
            console.log(`   [RISK] 主人视频纯文字也被吞(exit=7) → B站风控`)
            writeGuard(aid, { blocked: true })
            console.log(`   [GUARD] 账号(${aid})触发熔断：今日停止所有评论，明日自动恢复`)
          }
        } else if (loggedOut) {
          console.log(`   [SKIP] 账号(${aid})未登录（Cookie 失效）→ 本次不计入熔断，请到 Web UI 重新登录`)
          writeGuard(aid, { attempts: Math.max(0, (readGuard(aid).attempts || 0) - 1) })
        } else if (r.exitCode === 12) {
          console.log(`   [SKIP] 浏览器传输不可用(exit=12)，跳过 → 不计入熔断`)
          writeGuard(aid, { attempts: Math.max(0, (readGuard(aid).attempts || 0) - 1) })
        } else {
          console.log(`   [WARN] 评论失败 exit=${r.exitCode} → 累计失败`)
          const g = readGuard(aid)
          if ((g.attempts || 0) >= 3) {
            writeGuard(aid, { blocked: true })
            console.log(`   [GUARD] 账号(${aid})连续3次失败触发熔断：今日停评`)
          }
        }
        const bvCode = (r.out.match(/code=(-?\d+)/) || [])[1] || ''
        const verifiedState = parseVerifiedState(r.out)
        const rpid = (r.out.match(/rpid=(\d+)/) || [])[1] || ''
        writeWhaleLog({
          kind: 'comment', account: aid,
          note: `主人视频评论(${source}) "${msg.slice(0, 30)}" → ${v.upName || ''}`.slice(0, 80),
          target: v.bvid, success: ok, fakeSuccess,
          skipped: r.exitCode === 12,
          verifiedState,
          exitCode: r.exitCode,
          bvCode: bvCode ? Number(bvCode) : null,
          rpid: rpid || null,
        })
      }
    }
    const postCommentDelay = 120000 + Math.floor(Math.random() * 180000)
    console.log(`   [throttle] 主人补评后冷却 ${Math.round(postCommentDelay/1000)}s 再继续`)
    await new Promise(s => setTimeout(s, postCommentDelay))
  }

  writeJson(SELF_CHECK_FILE, { date: today })
  console.log(`   [self-check] ✅ 今天的主人作品补三连完成`)
}

// 评论子进程超时：必须覆盖「评论前 1.25x 全片播放」。
// 2026-12-10/11 实测：固定 330s 把 620s/504s 的视频（1.25x 需 496s/403s）全部 SIGKILL，
// 落盘成 success:false（面板显示"发送失败"），与评论框是否激活无关。
const WATCH_RATE = 1.25
const WATCH_MAX_MS = 20 * 60 * 1000        // 浏览器端软上限，与 bsk-comment 保持一致
const COMMENT_OVERHEAD_MS = 240 * 1000     // API 预热 + 开页 + 发评 + 匿名核验
const COMMENT_MIN_MS = 420 * 1000

async function fetchVideoDurationSec(bvid) {
  try {
    const r = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, { headers: makeHeaders() })
    const j = await r.json()
    return Number(j?.data?.duration) || 0
  } catch { return 0 }
}

function commentBudgetMs(durSec) {
  const watchMs = durSec > 0 ? (durSec * 1000) / WATCH_RATE : WATCH_MAX_MS
  return Math.min(WATCH_MAX_MS + COMMENT_OVERHEAD_MS, Math.max(COMMENT_MIN_MS, Math.round(watchMs + COMMENT_OVERHEAD_MS)))
}

async function runCommentTask(msg, video, opts = {}) {
  const budgetMs = opts.budgetMs || commentBudgetMs(await fetchVideoDurationSec(video.bvid))
  const watchMaxMs = Math.min(WATCH_MAX_MS, Math.max(120_000, budgetMs - COMMENT_OVERHEAD_MS))
  return new Promise((resolve) => {
    const task = JSON.stringify({
      name: `follow-new-${video.upName}`,
      targetUrl: `https://www.bilibili.com/video/${video.bvid}`,
      bvid: video.bvid,
      aid: String(video.aid || ''),
      template: msg,
      noMeme: !!opts.noMeme,
      _source: 'follow-watch',
      _upName: video.upName,
      _title: video.title || '',
      _watchMaxMs: watchMaxMs,
    })
    const proc = spawn(process.execPath, [path.join(process.cwd(), 'src', 'run-task-direct.mjs'), task], {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: process.cwd(),
      env: spawnEnv(),
    })
    let out = ''
    proc.stdout.on('data', d => { out += d.toString(); process.stdout.write(`   > ${d}`) })
    proc.stderr.on('data', d => { out += d.toString(); process.stderr.write(`   > ERR ${d}`) })
    // 子进程卡死保护：按「预估观看时长 + 收尾开销」自适应，下限 420s
    // （2026-11-16：评论验证窗口约 165s+，180s 会先把验证器掐死）
    const killer = setTimeout(() => {
      console.log(`   [TIMEOUT] 评论子进程 ${Math.round(budgetMs / 1000)}s 未结束，强制终止`)
      try { proc.kill('SIGKILL') } catch {}
    }, budgetMs)
    proc.on('close', (code) => { clearTimeout(killer); resolve({ out, exitCode: code }) })
    proc.on('error', (e) => { clearTimeout(killer); resolve({ out: out + String(e), exitCode: -1 }) })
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
        const r = await fetch(`https://api.bilibili.com/x/space/arc/search?mid=${OWNER_MID}&ps=30&pn=1&keyword=&order=pubdate`, { headers: hdrs })
        const text = await r.text()
        let j; try { j = JSON.parse(text) } catch { throw new Error(`HTTP ${r.status} 反爬`) }
        if (j?.code === -799) { console.log(`   Space arc [${acc.id}]: 限流(-799)`); continue }
        if (j?.code !== 0) { console.log(`   Space arc [${acc.id}]: code=${j.code}`); break }
        const out = []
        const seen = new Set()
        for (let pn = 1; pn <= 4; pn++) {
          const jj = pn === 1 ? j : await (await fetch(`https://api.bilibili.com/x/space/arc/search?mid=${OWNER_MID}&ps=30&pn=${pn}&keyword=&order=pubdate`, { headers: hdrs })).json()
          if (jj?.code !== 0) break
          const vlist = jj?.data?.list?.vlist || []
          for (const v of vlist) {
            if (!v.bvid || !v.aid || seen.has(v.bvid)) continue
            seen.add(v.bvid)
            out.push({
              type: 'video',
              bvid: v.bvid, aid: String(v.aid),
              title: String(v.title || '').replace(/<[^>]+>/g, ''),
              upMid: OWNER_MID, upName: v.author || OWNER_NAME,
              pubTs: Number(v.created || 0), play: Number(v.play || 0),
            })
          }
          if (vlist.length < 30) break
          await delay(800)
        }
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
    if (last.exitCode === 0) return
    if (last.skip) { console.log(`   [daily-coin] 今日已跳过（${last.skip}），不再重复尝试`); return }
    if (last.state) { console.log(`   [daily-coin] 今日已尝试 ${last.bvid}（${last.state}${last.code != null ? ` code=${last.code}` : ''}），跳过`); return }
  }

  const botAcc = pickBotAccount()
  const botAccountId = botAcc?.id || ''
  console.log(`\n🪙 === 每日给主人投一个硬币 (${today}) ===${botAccountId ? ` · 账号=${botAccountId}` : ''}`)

  const ledger = loadCoinLedger()

  // 先把能枚举到的作品并进名单（枚举失败不影响用旧名单）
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
      console.log(`   [daily-coin] Space 投稿失败: ${e.message}（改用名单里的已有记录）`)
    }
  }

  if (ownerVideos.length) {
    let added = 0
    for (const v of ownerVideos) {
      if (!v.bvid || !v.aid) continue
      if (!ledger.videos[v.bvid]) added++
      mergeLedgerVideo(ledger, { aid: v.aid, bvid: v.bvid, title: v.title, pubTs: v.pubTs })
    }
    saveCoinLedger(ledger)
    console.log(`   投币名单: 新增 ${added} 条，共 ${Object.keys(ledger.videos).length} 条`)
  } else {
    console.log(`   投币名单: 枚举失败，使用已有 ${Object.keys(ledger.videos).length} 条记录`)
  }

  // config 固定目标优先（显式配置才生效）
  const configCoinBvid = String(mainCfg.bili?.coinBvid || mainCfg.bili?.coin_bvid || '').trim()
  if (configCoinBvid) {
    let target = ledger.videos[configCoinBvid]
    if (!target) {
      try {
        const vi = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${configCoinBvid}`, { headers: makeHeaders() }).then(r => r.json())
        if (vi?.code === 0) {
          target = mergeLedgerVideo(ledger, { aid: vi.data.aid, bvid: configCoinBvid, title: vi.data.title, pubTs: vi.data.pubdate || 0 })
          saveCoinLedger(ledger)
        } else {
          console.log(`   config coinBvid=${configCoinBvid} 无效 (code=${vi?.code})`)
        }
      } catch (e) {
        console.log(`   config coinBvid 查询失败: ${e.message}`)
      }
    }
    if (target) {
      console.log(`   📌 使用 config 固定投币目标: ${target.title?.slice(0, 40) || configCoinBvid}`)
      await runCoin(target.aid, target.bvid, target.title, today)
      return
    }
  }

  // 按发布时间从早到晚：先投最早的作品，投满 2 枚再轮到下一个
  const candidates = Object.values(ledger.videos)
    .filter(v => v.bvid && v.aid && !['full', 'blocked'].includes(v.state))
    .sort((a, b) => (Number(a.pubTs) || Infinity) - (Number(b.pubTs) || Infinity))

  const RECENT = 6 * 3600 * 1000
  let pick = null
  let checked = 0
  for (const v of candidates) {
    if (Number(v.multiply) >= COIN_MAX_PER_VIDEO) { v.state = 'full'; continue }
    if (v.state === 'failed' && v.lastCheckedAt && Date.now() - v.lastCheckedAt < RECENT) continue
    const known = v.multiply != null && v.lastCheckedAt && Date.now() - v.lastCheckedAt < RECENT
    if (!known) {
      if (checked >= COIN_SCAN_LIMIT) break
      checked++
      const mult = await fetchOwnCoinCount(botAccountId, v.aid)
      if (mult === null) continue
      v.multiply = mult
      v.lastCheckedAt = Date.now()
      v.state = mult >= COIN_MAX_PER_VIDEO ? 'full' : mult > 0 ? 'coined' : 'uncoined'
      await new Promise(r => setTimeout(r, 800))
    }
    if (Number(v.multiply) >= COIN_MAX_PER_VIDEO) continue
    pick = v
    break
  }
  saveCoinLedger(ledger)

  if (!pick) {
    const total = Object.keys(ledger.videos).length
    console.log(`   [daily-coin] 名单里没有未投满的作品（共 ${total} 条），今日跳过`)
    writeJson(COIN_CHECK_FILE, { date: today, skip: 'all-full', total, ts: Date.now() })
    ledger.lastRun = { date: today, result: 'all-full', total, ts: Date.now() }
    saveCoinLedger(ledger)
    return
  }

  console.log(`   目标（最早未投满）: ${pick.title?.slice(0, 40) || '(无标题)'} BV=${pick.bvid} aid=${pick.aid} 已投=${pick.multiply ?? '?'}`)
  await runCoin(pick.aid, pick.bvid, pick.title, today)
}

async function runCoin(aid, bvid, title, today = new Date().toISOString().slice(0, 10)) {
  const botAcc = pickBotAccount()
  const botAccountId = botAcc?.id || ''
  const ledger = loadCoinLedger()
  const prev = ledger.videos[bvid] || {}

  const scriptsDir = path.join(process.cwd(), 'tools', 'commands')
  const coinArgs = [
    path.join(scriptsDir, 'coin.mjs'),
    '--aid', String(aid),
    '--bvid', bvid,
    '--multiply', '1',
    '--go',
  ]
  if (botAccountId) coinArgs.push('--accountId', String(botAccountId))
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

  const codeM = result.out.match(/code=(-?\d+)/)
  const msgM = result.out.match(/msg=(.+)/)
  const code = codeM ? Number(codeM[1]) : null
  const msg = msgM ? msgM[1].trim() : ''
  const ok = result.code === 0 || code === 0
  const overLimit = code === 34005 && /超过|上限/.test(msg)
  const already = code === 34002 || code === 34003 || code === 34008
  const blocked = code === 34005 && !overLimit

  // 投完回查真实已投枚数（34005 直接视为投满）
  let mult = await fetchOwnCoinCount(botAccountId, aid)
  if (mult === null || (ok && mult === 0)) {
    if (ok) mult = Math.min(COIN_MAX_PER_VIDEO, Number(prev.multiply ?? 0) + 1)
    else if (overLimit) mult = COIN_MAX_PER_VIDEO
  }

  const state = mult != null
    ? (mult >= COIN_MAX_PER_VIDEO ? 'full' : mult > 0 ? 'coined' : 'uncoined')
    : blocked ? 'blocked'
    : (ok || already) ? 'coined'
    : 'failed'

  mergeLedgerVideo(ledger, {
    aid: String(aid), bvid, title,
    pubTs: prev.pubTs || 0,
    multiply: mult != null ? mult : (prev.multiply ?? null),
    state,
    coinedAt: ((ok || already) && !prev.coinedAt) ? Date.now() : undefined,
    lastCheckedAt: Date.now(),
    lastCode: code,
    lastMsg: msg,
  })
  ledger.lastRun = { date: today, result: state, bvid, code, ts: Date.now() }
  saveCoinLedger(ledger)

  const label = state === 'full' ? '已投满' : state === 'coined' ? (ok ? '成功' : '已投过') : state === 'blocked' ? '禁止投币' : '异常'
  console.log(`   [daily-coin] ${label}${code != null ? ` code=${code}` : ''}${msg ? ` ${msg}` : ''} 已投=${mult ?? '?'}/2`)
  if (state === 'failed') console.log(`   [daily-coin] ⚠️ 投币异常 exit=${result.code}`)

  writeJson(COIN_CHECK_FILE, { date: today, bvid, exitCode: result.code, code, msg, state, ts: Date.now() })
  writeWhaleLog({
    kind: 'thought',
    event: 'daily-coin-to-owner',
    note: `每日给主人投币 ${bvid} ${label}${code != null ? ` code=${code}` : ''}`.slice(0, 80),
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
    try { await runPendingCommentRechecks() } catch (e) { console.log(`   [recheck] err: ${e.message}`) }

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
        const plainProbe = probeModeOn()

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

        // 评论策略（2026-11-08 主人定）：
        //   · 探针模式：只发 1 条/天第三方视频当试纸，纯文字；成功即自动毕业
        //   · 正常模式：关注更新不在此处即时评论，交给 pacedComment 按 10 分钟节奏、
        //     只在「关键词搜索 + 非热门 UP」结果里统一发（主人视频由 runOwnerSelfCheck 单独评论）
        if (NO_COMMENT) {
          console.log(`   [SKIP] --no-comment 养号模式，不发评论`)
        } else if (probeModeOn()) {
          const aid = getActiveAccountId()
          if (isOwner) {
            console.log(`   [SKIP] 探针模式：主人视频评论暂停（三连/弹幕照跑）`)
          } else if (!canComment(aid)) {
            console.log(`   [SKIP] 账号(${aid})保护：今日已被控，停发评论`)
          } else if (probeUsed(aid) >= PROBE_DAILY_LIMIT) {
            console.log(`   [SKIP] 探针模式：今日探针 ${PROBE_DAILY_LIMIT}/${PROBE_DAILY_LIMIT} 已用完，主动评论暂停（明日恢复）`)
          } else {
            const { msg, source } = await pickCommentMsg(v.title, isOwner, true)
            writeGuard(aid, { attempts: (readGuard(aid).attempts || 0) + 1 })
            console.log(`   comment(${source}，探针纯文字/无图): ${msg}`)
            const r = await runCommentTask(msg, v, { noMeme: true })
            const fakeSuccess = r.exitCode === 7
            const ok = r.exitCode === 0
            const loggedOut = r.exitCode === 8
            if (ok) {
              console.log(`   [OK] 探针发出`)
              writeGuard(aid, { success: true, blocked: false })
              markProbe(aid)
              console.log(`   [PROBE] ✅ 探针真成功（匿名可见）`)
              graduateProbeMode()
            } else if (fakeSuccess) {
              console.log(`   [RISK] 假成功/仅自己可见 (exit=7) → B站风控吞了`)
              writeGuard(aid, { blocked: true })
              markProbe(aid)
              console.log(`   [GUARD] 账号(${aid})触发熔断：今日停止所有评论，明日自动恢复`)
              console.log(`   [PROBE] 今日探针仍被吞（${probeUsed(aid)}/${PROBE_DAILY_LIMIT}），明日再探`)
            } else if (loggedOut) {
              console.log(`   [SKIP] 账号(${aid})未登录（Cookie 失效）→ 本次不计入熔断`)
              writeGuard(aid, { attempts: Math.max(0, (readGuard(aid).attempts || 0) - 1) })
            } else if (r.exitCode === 12) {
              console.log(`   [SKIP] 浏览器传输不可用(exit=12)，探针跳过 → 不计入熔断、不消耗探针配额`)
              writeGuard(aid, { attempts: Math.max(0, (readGuard(aid).attempts || 0) - 1) })
            } else {
              console.log(`   [WARN] 探针可能失败 exit=${r.exitCode} → 累计失败`)
              const g = readGuard(aid)
              if ((g.attempts || 0) >= 3) { writeGuard(aid, { blocked: true }); console.log(`   [GUARD] 连续3次失败触发熔断`) }
            }
            const bvCode = (r.out.match(/code=(-?\d+)/) || [])[1] || ''
            const verifiedState = parseVerifiedState(r.out)
            const rpid = (r.out.match(/rpid=(\d+)/) || [])[1] || ''
            writeWhaleLog({
              kind: 'comment', account: aid,
              note: `探针评论(${source}) "${msg.slice(0, 30)}" → ${v.upName || ''}`.slice(0, 80),
              target: v.bvid, success: ok, fakeSuccess,
              verifiedState,
              exitCode: r.exitCode, bvCode: bvCode ? Number(bvCode) : null,
              rpid: rpid || null,
            })
          }
        } else {
          console.log(`   [PACED] 正常模式：此视频留待节奏评论（10 分钟/只评搜索到的非热门 UP）`)
        }

        const updateDelay = 12000 + Math.floor(Math.random() * 10000)
        await new Promise(s => setTimeout(s, updateDelay))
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

    // 每轮都尝试节奏评论（内部有间隔节流 + 探针模式跳过 + 熔断跳过）
    try { await pacedComment(fresh.length ? fresh : []) } catch (e) { console.log(`   [paced] err: ${e.message}`) }
  } catch (e) {
    console.log(`  [${rounds}] poll failed: ${e.message} (continue)`)
  }

  // 节奏评论到点就醒：刚发完一条时按「上次评论时间 + 间隔」精确对齐下一轮，
  // 避免 5 分钟轮询把 10 分钟节奏拖成 12~15 分钟
  let sleepMs = INTERVAL * 1000
  if (!NO_COMMENT && !probeModeOn() && lastCommentAt > 0) {
    const dueIn = lastCommentAt + commentIntervalMs() - Date.now()
    if (dueIn > 0 && dueIn < sleepMs) sleepMs = Math.max(10_000, dueIn)
  }
  await new Promise(s => setTimeout(s, sleepMs))
}