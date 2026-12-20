import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveBangumi, parseSeasonId, lookupEpisodeByBvid, isNon正片 } from '../tools/commands/bangumi.mjs'
import { pickMeme, uploadMeme, uploadImageFile, sendCommentDirect } from '../tools/lib/at-reply.mjs'
import { pickMaterialForText, materialPath, recordUsage } from '../tools/lib/materials.mjs'
import { watchVideo, browseAway } from '../tools/lib/watch.mjs'
import { sendCommentViaBrowser } from '../tools/lib/bsk-comment.mjs'
import { loadCreds, buildBiliCookie, biliUserAgent } from '../tools/lib/creds.mjs'
import { chat } from './doubao-client.mjs'
import { PATHS } from './config.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const BILI_MJS = path.join(ROOT, 'tools', 'bili.mjs')
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// ── 评论过程写日记（分身日记里能直接看到浏览器发评走到哪一步）──────────
function appendWhale(entry) {
  try {
    fs.appendFileSync(PATHS.whaleLogFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
  } catch {}
}

// ── comment-guard 读取（与 follow-await 里的 canComment 对齐）───────────
// 用函数形式内联，避免 import follow-await 那一大坨依赖
function bjDate() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

function loadGuardForTask(task) {
  // 确定目标账号：任务指定的优先，否则 activeId
  let accountId = task.accountId || ''
  if (!accountId) {
    try {
      const acc = JSON.parse(fs.readFileSync(path.join(PATHS.dataDir, 'accounts.json'), 'utf8'))
      accountId = acc.activeId || acc.defaultId || ''
    } catch {}
  }
  if (!accountId) return { accountId: '', guard: { skip: false }, probeOnly: false }

  const bjToday = bjDate()
  let guard = { skip: false, reason: '', probeOnly: false }
  try {
    const m = JSON.parse(fs.readFileSync(path.join(PATHS.dataDir, 'comment-guard.json'), 'utf8'))
    const g = m[accountId] || {}
    // 静默养号期（pauseUntil 未过期则拦；过期已由 follow-await 即时解锁清除）
    if (g.pauseUntil && g.pauseUntil >= bjToday) {
      return { accountId, guard: { skip: true, reason: `⛔ 账号(${accountId}) 静默养号中（至 ${g.pauseUntil}），任务跳过` }, probeOnly: false }
    }
    // 熔断冷却
    if (g.blocked === true) {
      return { accountId, guard: { skip: true, reason: `⛔ 账号(${accountId})今日评论已熔断，任务跳过` }, probeOnly: false }
    }
    // 探针期：不拦，但后续降级处理
    guard.probeOnly = g.probeToday === true
  } catch {}

  // 非活跃时段拦截（与 canComment 对齐：09:00-22:00 之间发）
  const bjHour = new Date(Date.now() + 8 * 3600 * 1000).getUTCHours()
  if (bjHour < 9 || bjHour >= 22) {
    return { accountId, guard: { skip: true, reason: `🌙 非活跃时段（09:00-22:00），任务跳过` }, probeOnly: guard.probeOnly }
  }
  // 探针期限 09:00 后
  if (guard.probeOnly && bjHour < 9) {
    return { accountId, guard: { skip: true, reason: `🌙 账号(${accountId})探针期需 09:00 后放行` }, probeOnly: true }
  }
  return { accountId, guard, probeOnly: guard.probeOnly }
}

// 发评论前先确认当前账号仍处于登录态：Cookie 过期（-101）时直接跳过，
// 避免"任务看起来执行了、其实一条也没发出去"，也不会污染评论熔断计数。
// nav 查询放在子进程里执行，避免在主进程里 fetch 后立即 exit 触发 libuv 断言崩溃。
const NAV_JS = `
fetch('https://api.bilibili.com/x/web-interface/nav', {
  headers: {
    'user-agent': process.env.BILI_UA,
    referer: 'https://www.bilibili.com/',
    cookie: process.env.BILI_COOKIE,
  },
}).then(r => r.json()).then(j => console.log(JSON.stringify(j))).catch(() => console.log('{}'))
`

function checkLogin() {
  let c
  try { c = loadCreds() } catch (e) {
    console.log(`   ⚠️ 取不到凭据，跳过登录态预检：${String(e.message).slice(0, 60)}`)
    return null
  }
  const cookie = buildBiliCookie(c)
  const r = spawnSync(process.execPath, ['-e', NAV_JS], {
    encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, BILI_COOKIE: cookie, BILI_UA: biliUserAgent(c) },
  })
  let j = null
  try { j = JSON.parse(String(r.stdout || '').trim()) } catch {}
  if (j && j.code === 0 && j.data?.isLogin) return j.data
  if (!j) {
    console.log('   ⚠️ 登录态预检失败（网络异常，照常尝试发送）')
    return null
  }
  console.error(`   ⛔ 当前账号未登录（nav code=${j.code ?? '?'} ${j.message || ''}）`)
  console.error(`   ⛔ Cookie 已失效，本次抢楼跳过。请到 Web UI → 账号卡片重新扫码/填 Cookie 后重试`)
  process.exitCode = 8
  return false
}

// timeoutMs 默认 120s；评论命令要传更长——comment.mjs 的验证窗口是
// 10+20+30+45+60 ≈ 165s（再加 5 次 × 5 页的请求耗时），影子评论永远等满全程，
// 用 120s 会把验证器掐死在半路，落盘成 exit 1（2026-11-16 实测：面板显示"发送失败"，
// 真实原因是验证被自己的超时 kill，既不是 exit 7 也不是 exit 9）。
function runBili(args, timeoutMs = 120_000) {
  const result = spawnSync(process.execPath, [BILI_MJS, ...args], {
    encoding: 'utf8', timeout: timeoutMs, cwd: ROOT, env: process.env,
  })
  const out = String(result.stdout || '').trim()
  const err = String(result.stderr || '').trim()
  return { code: result.status ?? 1, out, err }
}

function bvToAid(bv) {
  const r = spawnSync(process.execPath, ['-e', `
    fetch('https://api.bilibili.com/x/web-interface/view?bvid=${bv}')
      .then(r=>r.json())
      .then(j=>{console.log(j?.data?.aid || '')})
      .catch(()=>{})
  `], { encoding: 'utf8', timeout: 30_000 })
  return String(r.stdout || '').trim()
}

async function expandMessage(template, vars) {
  let msg = template
  // 备选池：[[A|B|C]] → 随机选一条（避免每集发同一句话被反作弊盯上）
  msg = msg.replace(/\[\[([^\]]+)\]\]/g, (_, pool) => {
    const opts = pool.split('|').map(s => s.trim()).filter(Boolean)
    if (!opts.length) return ''
    return opts[Math.floor(Math.random() * opts.length)]
  })
  for (const [k, v] of Object.entries(vars)) {
    msg = msg.replace(new RegExp('\\{' + k + '\\}', 'g'), String(v || ''))
  }
  return msg
}

// ── 主号抢楼：改用 AI 结合剧集信息生成，不再复用固定模板 ─────────────
// 模板池只有几句话，每周发同一批句子很容易被反作弊识别。这里把剧集名、
// 集数、视频简介和原模板语气一起交给豆包，让每次文案都不一样；失败再回退模板。
async function fetchVideoContext(bv) {
  try {
    const j = await (await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bv}`, {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
    })).json()
    if (j?.code !== 0) return ''
    const d = j.data || {}
    return [d.title, d.tname, String(d.desc || '').replace(/\s+/g, ' ').slice(0, 300)]
      .filter(Boolean).join(' | ')
  } catch { return '' }
}

function stripEmoji(s) {
  return String(s).replace(/\p{Extended_Pictographic}/gu, '').replace(/\s+/g, ' ').trim()
}

async function genAiComment(task, bangumiInfo, bv, plainOnly) {
  const ep = bangumiInfo?.latest || {}
  const work = bangumiInfo?.title || task._title || ''
  const epLabel = [ep.index ? `第${ep.index}集` : '', ep.title || ep.index_title || ''].filter(Boolean).join(' ')
  const context = await fetchVideoContext(bv)
  const hint = String(task.template || '')
    .replace(/\[\[([^\]]+)\]\]/g, (_, p) => p.split('|').slice(0, 2).join(' / '))
    .slice(0, 200)
  const sys = '你是B站普通观众，正在看刚更新的国产动画。写一条自然、口语化的短评，像真人随手发的，不像营销号。'
  const user = [
    `作品：《${work}》${epLabel || ''}，更新日期：${ep.pub_date || '今天'}。`,
    context ? `视频信息：${context}` : '',
    hint ? `可参考的语气（别照抄）：${hint}` : '',
    '要求：只输出一条评论，20-45 字；不要@任何人；不要写“前排/抢楼/沙发/打卡/蹲点”；不要照抄参考句；不要编造具体剧情细节（没看正片时只谈观感、节奏、作画、角色表现、追更感受）；不要政治、军事、国际、历史等敏感内容；最多 1 个 emoji（纯文字模式则不要 emoji）；直接输出评论文本。',
  ].filter(Boolean).join('\n')
  try {
    const r = await chat([
      { role: 'system', content: sys },
      { role: 'user', content: user },
    ], { max_tokens: 120, temperature: 1.1 })
    let msg = String(r.content || '').trim()
      .replace(/^["'“”「」]|["'“”「」]$/g, '')
      .replace(/\s+/g, ' ')
    if (plainOnly) msg = stripEmoji(msg)
    if (!msg) return ''
    if (msg.length > 60) msg = msg.slice(0, 60)
    console.log(`   🤖 AI 写评论（${msg.length}字）`)
    return msg
  } catch (e) {
    console.log(`   🤖 AI 评论生成失败：${String(e.message).slice(0, 80)}`)
    return ''
  }
}

// ── 「正片后发」的等待窗口 ────────────────────────────────────────────────
// 定时点（如 12:00）刚到的那一刻，新一集往往还没出现在 season 接口里。
// 这时直接发，就会落到上一周的旧集 / 预告页上（2026-11-07 实测踩过）。
// 判据：最新正片的 pub_time 距今超过 1 天 → 本周新集肯定还没上线。
// （阈值别压太短：错过触发点后补跑时，最新正片可能已经是几小时前发的，
//   那种情况应该直接发，而不是再等。）
const EP_STALE_MS = 24 * 60 * 60 * 1000
const EP_WAIT_INTERVAL_MS = 60 * 1000
const EP_WAIT_MAX_MS = 25 * 60 * 1000

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

function isStaleEpisode(info) {
  const t = Number(info?.latest?.pub_time || 0) * 1000
  if (!t) return true
  return Date.now() - t > EP_STALE_MS
}

async function main() {
  const raw = process.argv[2]
  let task
  try { task = JSON.parse(raw) } catch {
    console.error('direct-runner 需要一个 JSON task 参数')
    process.exit(1)
  }

  console.log(`\n🚀 === 纯脚本直达模式（0 token）===`)
  console.log(`   任务: ${task.name}`)
  console.log(`   目标: ${task.targetUrl || '(无)'}`)

  let commentsEnabled = true
  try {
    const cfg = JSON.parse(fs.readFileSync(PATHS.configFile, 'utf8'))
    commentsEnabled = !cfg.comments || cfg.comments.enabled !== false
  } catch {}
  if (!commentsEnabled) {
    console.log(`   🌿 养号模式：全局评论开关已关闭，跳过本次评论`)
    process.exit(0)
  }

  // ── comment-guard 门禁对齐 ──────────────────────────────────
  // Day 20 翻车教训：定时任务是独立进程，之前完全不读 comment-guard，
  // 导致守望熔断后定时任务照样硬冲。这里补齐门禁。
  const guardInfo = loadGuardForTask(task)
  if (guardInfo.guard.skip) {
    console.log(`   ${guardInfo.guard.reason}`)
    process.exitCode = 0  // 不算失败，只是不该发
    process.exit(0)
  }
  if (guardInfo.probeOnly) {
    console.log(`   🛡️ 账号(${guardInfo.accountId})处于解封/熔断探针期，自动降级：禁用表情包、纯文字发送`)
  }
  const { probeOnly } = guardInfo

  const who = checkLogin()
  if (who === false) return
  if (who) console.log(`   👤 账号: ${who.uname} (mid=${who.mid}, level=${who.level_info?.current_level ?? '?'})`)

  // ── 浏览器传输层（2026-12-06）─────────────────────────────────────
  // 背景：同账号 API 发评被影子屏蔽，浏览器模拟手动可公开 → 瓶颈在请求路径。
  // 仅当配置启用 且 当前登录账号 == bsk Edge 登录账号时走浏览器；否则原 API。
  // 三连/弹幕不走这里，仍由各自命令处理。
  let useBrowser = false
  let browserCfg = null
  try {
    const cfg = JSON.parse(fs.readFileSync(PATHS.configFile, 'utf8'))
    browserCfg = cfg.browserComment
    if (browserCfg && browserCfg.enabled && who && String(who.mid) === String(browserCfg.accountMid)) {
      useBrowser = true
    }
  } catch {}
  if (useBrowser) console.log(`   🌐 传输层=browser（bsk Edge，scope=${browserCfg.scope || 'doubao-bot'}）`)

  let bv = ''
  let bangumiInfo = null

  const ps = parseSeasonId(task.targetUrl)
  if (ps) {
    console.log(`   🔗 检测到番剧 ${ps.type}=${ps.id}，解析最新正片...`)
    let r = await resolveBangumi(task.targetUrl)
    if (!r.ok) {
      if (r.reason === 'preview-only') {
        console.error(`   ⛔ ${r.error}`)
        process.exit(11)
      }
      console.error(`   ❌ 番剧解析失败: ${r.error}`)
      process.exit(1)
    }
    // 正片后发：新集还没上线就等，最多等 15 分钟；仍没有就放弃（宁可今天没发，
    // 也不发到上周旧集/预告页上 —— 那种评论列表里看不到，等同于被吞）
    if (isStaleEpisode(r)) {
      const deadline = Date.now() + EP_WAIT_MAX_MS
      let attempt = 0
      while (isStaleEpisode(r) && Date.now() < deadline) {
        attempt += 1
        const waitMin = Math.round(EP_WAIT_INTERVAL_MS / 60000)
        console.log(`   ⏳ 新一集还没上线（最新正片 ${r.latest.pub_date || '?'}），去热门逛一逛再回来查（第 ${attempt} 次）`)
        // 真人不会干等刷新：去首页/热门随便看一两个短视频，到点再回来查更新
        await browseAway({ budgetMs: EP_WAIT_INTERVAL_MS, excludeBv: r.latest?.bvid || '' })
        console.log(`   🔄 逛完回来查更新（约 ${waitMin} 分钟一次）`)
        const again = await resolveBangumi(task.targetUrl)
        if (again.ok) r = again
      }
      if (isStaleEpisode(r)) {
        console.error(`   ⛔ 等满 ${Math.round(EP_WAIT_MAX_MS / 60000)} 分钟仍是旧集（${r.latest.pub_date || '?'}），本次不发，避免发到预告页/旧集`)
        process.exit(10)
      }
      console.log(`   ✅ 新一集已上线：${r.latest.pub_date || '?'}`)
    }
    bv = r.latest.bvid
    bangumiInfo = r
    console.log(`   ✅ 《${r.title}》第${r.latest.index || r.latest.title || '?'}集 → ${bv}`)
  } else if (task.targetUrl) {
    const bvMatch = task.targetUrl.match(/(BV[\w]+)/)
    if (bvMatch) {
      bv = bvMatch[1]
      // 预告片不评论：BV 直传绕过了 season 的正片过滤，这里单独查一次
      // （view 的 redirect_url 带 /ep\d+ 才说明是番剧视频；预告的 badge/show_title 会命中 SKIP_TOKENS）
      const epInfo = await lookupEpisodeByBvid(bv)
      if (epInfo && isNon正片(epInfo)) {
        console.error(`   ⛔ ${bv} 是预告/花絮（${epInfo.show_title || epInfo.title || ''}），按规则不评论`)
        process.exit(11)
      }
      console.log(`   ✅ 从链接提取 BV: ${bv}`)
    } else {
      console.error(`   ❌ 无法从链接提取 BV 号: ${task.targetUrl}`)
      process.exit(1)
    }
  } else {
    console.error(`   ❌ 任务没有 targetUrl`)
    process.exit(1)
  }

  // 不抢第一：新集发布后 1-3 分钟再操作（真观众不会 0 秒到场）
  if (bangumiInfo?.latest?.pub_time) {
    const targetSec = 60 + Math.floor(Math.random() * 121) // 60-180s
    const waitMs = bangumiInfo.latest.pub_time * 1000 + targetSec * 1000 - Date.now()
    if (waitMs > 0) {
      const liveSec = Math.max(0, Math.round((Date.now() - bangumiInfo.latest.pub_time * 1000) / 1000))
      console.log(`   ⏳ 新集已上线 ${liveSec}s，再等 ${Math.round(waitMs / 1000)}s（发布后约 ${targetSec}s 再发，不抢第一）`)
      await sleep(waitMs)
    }
  }

  let aid = String(task.aid || '')
  if (!aid) {
    console.log(`   📌 task 未携带 aid，BV→aid 查询（1 次 GET）...`)
    aid = bvToAid(bv)
  }
  if (!aid) {
    console.error(`   ❌ BV ${bv} 查不到 aid`)
    process.exit(1)
  }
  console.log(`   📌 aid=${aid}${task.aid ? ' (task 直传，省 1 次请求)' : ''}`)

  const vars = {
    bv,
    aid,
    title: bangumiInfo?.title || '',
    index: bangumiInfo?.latest?.index || bangumiInfo?.latest?.title || '',
    date: bangumiInfo?.latest?.pub_date || new Date().toLocaleDateString('sv-SE'),
    owner: task.ownerRef || '',
    ownerBV: task.ownerRef || '',
  }
  // 主号定时任务（非 follow 来源）改用 AI 生成，避免固定模板重复被识别
  let message = ''
  if (!task._source && task.template) {
    message = await genAiComment(task, bangumiInfo, bv, probeOnly)
  }
  if (!message) {
    if (!task._source && task.template) console.log(`   📝 使用原模板池兜底`)
    message = await expandMessage(task.template || '前排占位~', vars)
  }
  // probeOnly / 探针期：不追加 @（装饰型特征）
  if (task.ownerRef && !probeOnly && !message.includes('@') && !message.includes(task.ownerRef)) {
    message = message + ` @${task.ownerRef} 来看呀`
  }
  message = message.replace(/"/g, '「').slice(0, 900)

  console.log(`\n   📝 评论内容: ${message.slice(0, 120)}${message.length > 120 ? '...' : ''}`)

  let pictures = null
  let memeName = ''
  if (task.noMeme || probeOnly) {
    if (probeOnly) console.log(`   🎨 探针期 → 强制纯文字发送`)
    else console.log(`   🎨 表情包已关闭（noMeme=true）→ 纯文字发送`)
  } else {
    try {
      // 角色二创素材优先：标题/番剧名/评论文案命中角色才配图
      const matchText = `${task._title || ''} ${bangumiInfo?.title || ''} ${message}`
      const mat = pickMaterialForText(matchText)
      if (mat) {
        try {
          const pic = await uploadImageFile(materialPath(mat), 'mat:' + mat.id)
          if (pic?.img_src) {
            pictures = pic
            memeName = `${mat.character || '角色'}·${mat.name || ''}`
            recordUsage(mat.id, bv)
            console.log(`   🎴 角色素材命中: ${memeName} (${mat.file}) → 已上传图床`)
          }
        } catch (e) {
          console.log(`   🎴 角色素材上传失败，回退表情包：${String(e.message).slice(0, 80)}`)
        }
      }
      if (!pictures) {
        const meme = pickMeme((task._title || '') + ' ' + message, message)
        const pic = await uploadMeme(meme.file)
        if (pic?.img_src) {
          pictures = pic
          memeName = meme.name
          console.log(`   🎨 匹配表情: ${meme.name} (${meme.file}) → 已上传图床`)
        }
      }
    } catch (e) {
      console.log(`   🎨 配图失败，降级纯文字：${String(e.message).slice(0, 80)}`)
    }
  }

  // 真人行为：先看一会儿目标视频，再发评论（观看失败只记录，不阻断发评）
  const watch = await watchVideo({ bvid: bv, aid, minSec: 30, maxSec: 90, label: '目标视频' })
  if (watch.ok) console.log(`   👀 观看完成 ${watch.watchedSec}s（playurl=${watch.playCode ?? '?'}, beat=${watch.beatCode ?? '?'}），准备评论`)
  else console.log(`   👀 观看预热未完成（${watch.error}），继续评论`)

  let result
  if (useBrowser) {
    console.log(`   📤 浏览器传输：驱动 Edge 发评（transport=browser）...`)
    if (pictures) console.log(`   🎨 浏览器传输暂不支持配图，降级纯文字`)
    const steps = []
    const r = await sendCommentViaBrowser({
      bskPath: (browserCfg && browserCfg.bskPath) || 'bsk',
      scope: (browserCfg && browserCfg.scope) || 'doubao-bot',
      bvid: bv, aid, message,
      botMid: String(who.mid),
      // 观看窗口由上游按视频时长下发，避免超出子进程超时预算
      watch: task._watchMaxMs ? { maxMs: Number(task._watchMaxMs) } : {},
      onEvent: (ev) => {
        steps.push(ev)
        // 点发布之前先落一条"意图"：之后就算进程被杀，日记里也能看到这条没定论
        if (ev.stage === 'intent') {
          appendWhale({
            kind: 'comment',
            phase: 'intent',
            account: guardInfo.accountId || '',
            note: `发评意图(浏览器) "${String(message).slice(0, 40)}" → ${task._upName || ''}`.slice(0, 80),
            target: bv,
            success: null,
            exitCode: null,
          })
        }
        // 观看结束先记一笔：长视频要看好几分钟，日记里能看出"还在跑"而不是没动静
        if (ev.stage === 'watch') {
          appendWhale({
            kind: 'thought',
            event: 'browser-comment-watch',
            note: `浏览器发评：看完 ${ev.watchedSec || 0}/${ev.duration || 0}s，开始找评论框 → ${task._upName || ''}`.slice(0, 80),
            target: bv,
          })
        }
      },
    })
    // 过程摘要进日记：看得见「看了多久 / 有没有点发布 / rpid / 核验结果」
    const byStage = (s) => steps.find(x => x.stage === s)
    const w = byStage('watch'), pub = byStage('publish'), rp = byStage('rpid'), vf = byStage('verify')
    const parts = []
    if (w) parts.push(`观看 ${w.watchedSec}/${w.duration}s${w.ended ? '(看完)' : w.timedOut ? '(软上限停)' : ''}`)
    parts.push(pub ? '已点发布' : `未发布${steps.length ? `（卡在 ${steps[steps.length - 1].stage}）` : ''}`)
    if (rp) parts.push(`rpid=${rp.note}`)
    if (vf) parts.push(`核验=${vf.note}`)
    if (!steps.length) {
      const firstLine = String(r.out || '').split('\n')[0].slice(0, 46)
      parts.push(r.code === 12 ? `浏览器传输不可用${firstLine ? `（${firstLine}）` : ''}` : `退出码 ${r.code}`)
    }
    appendWhale({
      kind: 'thought',
      event: 'browser-comment',
      note: `浏览器发评过程：${parts.join(' · ')} → ${bv}`.slice(0, 120),
      target: bv,
    })
    result = { code: r.code, out: r.out, err: '' }
  } else if (pictures) {
    console.log(`   📤 带图发送中...`)
    const j = await sendCommentDirect({ aid, bvid: bv, message, pictures, skipWatch: true })
    const code = j?.code ?? -1
    const msg = j?.message ?? ''
    if (code === 0) {
      const rpid = j?.data?.rpid_str ?? j?.data?.rpid
      const vs = j._verifiedState ?? null
      const fake = !!j._fakeSuccess
      const vblocked = !!j._verifyBlocked
      console.log(`   ✅ 带图发送成功！rpid=${rpid} state=${vs ?? '?'} [${memeName}] 0 token 消耗`)
      const outParts = [`code=0`, `rpid=${rpid}`, `meme=${memeName}`]
      if (vs !== null) outParts.push(`[state-check] state=${vs}`)
      result = { code: 0, out: outParts.join('\n'), err: '' }
      if (fake) result.code = 7
      else if (vblocked || j._verifyInconclusive) result.code = 9
    } else {
      console.log(`   ⚠️ 带图被拒(${code}: ${msg})，降级纯文字...`)
      result = runBili(['comment', '--oid', aid, '--bvid', bv, '--message', message, '--go', '--auto'], 300_000)
    }
  } else {
    console.log(`   📤 纯文字发送中...`)
    result = runBili(['comment', '--oid', aid, '--bvid', bv, '--message', message, '--go', '--auto'], 300_000)
  }
  console.log(result.out.split('\n').map(l => '   ' + l).join('\n'))
  if (result.err) console.log(result.err.split('\n').map(l => '   ERR: ' + l).join('\n'))

  if (result.code === 12) {
    console.error(`\n   ⏭️  浏览器传输不可用，跳过本次评论（不计熔断、不回退 API）`)
    process.exit(12)
  }

  if (result.code !== 0 && result.code !== 7 && result.code !== 9) {
    console.error(`\n   ❌ 发送失败（exit ${result.code}）`)
    process.exit(result.code)
  } else if (result.code === 7) {
    console.error(`\n   ⚠️ 评论被风控/假成功（exit 7）`)
    process.exit(7)
  } else if (result.code === 9) {
    // exit 9 主动复查：拿 rpid 去公开列表核对，把"说不清"变成明确结论
    const rpid = (String(result.out || '').match(/rpid[=:]\s*(\d+)/) || [])[1]
    if (rpid) {
      console.log(`\n   🔍 exit 9，用 rpid=${rpid} 主动复查公开性...`)
      const rv = await reVerifyComment(aid, rpid)
      console.log(`   🔍 复查结果: ${rv.status}（列表可达=${rv.reachable} 扫描=${rv.seen}条）`)
      if (rv.status === 'visible') {
        console.log(`   ✅ 复查：评论已公开 → 判定成功`)
        process.exit(0)
      }
      if (rv.status === 'shadow') {
        console.error(`   ❌ 复查：公开列表可达但找不到 rpid=${rpid} → 判定被吞，触发熔断（exit 7）`)
        process.exit(7)
      }
    } else {
      console.log(`   ⚠️ exit 9 但未能从输出里取到 rpid，无法复查`)
    }
    console.error(`\n   ⚠️ 已发出但公开列表不可达，无法验证公开性（exit 9，非假成功，不计熔断）`)
    process.exit(9)
  }
}

// exit 9 复查：用 rpid 去公开列表 + detail 核对，返回 visible / shadow / unknown
async function reVerifyComment(aid, rpid) {
  const H = { 'user-agent': UA, referer: 'https://www.bilibili.com/' }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  let reachable = false, seen = 0, found = false
  for (let attempt = 0; attempt < 3 && !found; attempt++) {
    for (const mode of [2, 3]) {
      let next = 0
      for (let p = 0; p < 3 && !found; p++) {
        try {
          const u = `https://api.bilibili.com/x/v2/reply/main?oid=${aid}&type=1&mode=${mode}&next=${next}&ps=20`
          const j = await (await fetch(u, { headers: H })).json()
          if (j?.code === 0) reachable = true
          const reps = j?.data?.replies || []
          seen += reps.length
          for (const r of reps) { if (String(r.rpid) === String(rpid)) { found = true; break } }
          if (found || j?.data?.cursor?.is_end) break
          next = j?.data?.cursor?.next
          if (!next) break
          await sleep(1000)
        } catch { break }
      }
      if (found) break
    }
    if (!found) await sleep(3000)
  }
  // detail 佐证：可见返回 root；影子屏蔽匿名查会 12089（不存在）
  let detailMissing = false
  try {
    const d = await (await fetch(`https://api.bilibili.com/x/v2/reply/detail?oid=${aid}&type=1&root=${rpid}`, { headers: H })).json()
    if (d?.code === 12089 || (!d?.data?.root && d?.code === 0)) detailMissing = true
  } catch {}
  let status = 'unknown'
  if (found) status = 'visible'
  else if (reachable && seen >= 20) status = 'shadow' // 列表能拉到、却没这条 → 被吞
  return { status, reachable, seen, detailMissing }
}

main().catch(e => {
  console.error('   💥 异常:', e.message)
  process.exit(1)
})