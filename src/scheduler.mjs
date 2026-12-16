import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { PATHS } from './config.mjs'
import { buildTaskBrief, writeBriefReport } from './task-brief.mjs'
import { fetchWithBiliCookies, logCookieHeartbeat } from './cookie-keeper.mjs'

const REAL_USER_HOMEDIR = PATHS.realHome

function spawnEnv() {
  const env = { ...process.env }
  if (process.env.USERPROFILE !== REAL_USER_HOMEDIR) {
    env.USERPROFILE = REAL_USER_HOMEDIR
    env.HOME = REAL_USER_HOMEDIR
  }
  return env
}

import { auditCookieWrite } from './cookie-audit.mjs'

const DATA_DIR = PATHS.dataDir
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json')
const STATE_FILE = path.join(DATA_DIR, 'scheduler-state.json')
const PRECHECK_FILE = path.join(DATA_DIR, 'cookie-precheck-state.json')
const PRECHECK_LEAD_MIN = 60 // 任务触发前多少分钟做 Cookie 预检
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json')
const CREDS_FILE = PATHS.credFile
// 任务运行锁：任务执行期间写出，follow-await 看到后冻结节奏评论，避免串号
const TASK_LOCK_FILE = path.join(DATA_DIR, 'task-running.json')

const BILI_FIELDS = ['sessdata', 'bili_jct', 'buvid3', 'buvid4', 'buvid_fp', 'b_lsid']

function readAccounts() {
  try { return JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8')) } catch { return { accounts: [], defaultId: null, activeId: null } }
}
function writeAccounts(a) {
  const before = readJson(ACCOUNTS_FILE, null)
  writeJson(ACCOUNTS_FILE, a)
  auditCookieWrite('scheduler', { accountsBefore: before, accountsAfter: a, note: 'switch/restore' })
}

async function applyAccount(account) {
  if (!fs.existsSync(CREDS_FILE)) return false
  const creds = readJson(CREDS_FILE, {})
  let changed = false
  for (const f of BILI_FIELDS) {
    if (account[f] !== undefined && account[f] !== creds[f]) {
      creds[f] = account[f]
      changed = true
    }
  }
  if (account.sessdata && creds.sessdata !== account.sessdata) { creds.sessdata = account.sessdata; changed = true }
  if (account.bili_jct && creds.bili_jct !== account.bili_jct) { creds.bili_jct = account.bili_jct; creds.biliJct = account.bili_jct; changed = true }

  if (account.sessdata) {
    try {
      const cookieHeader = `SESSDATA=${account.sessdata}; bili_jct=${account.bili_jct || account.biliJct || ''}; buvid3=${account.buvid3 || ''}`
      const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      const nav = await (await fetchWithBiliCookies('https://api.bilibili.com/x/web-interface/nav', {
        headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie: cookieHeader },
      }, account.id)).json()
      logCookieHeartbeat(account, 'switch', nav, account.sessdata)
      if (nav?.code === 0 && nav?.data?.mid) {
        const navMid = String(nav.data.mid)
        const accountMid = String(account.uid || account.mid || '')
        if (accountMid && navMid !== accountMid) {
          console.error(`  ⚠️ 账号 ${account.id} 的 cookie 属于 mid=${navMid}，但账号配置里写的是 mid=${accountMid}！cookie 可能已被主号覆盖`)
        } else {
          console.log(`  ✅ 账号 ${account.id} cookie 有效 (${nav.data.uname}, mid ${navMid})`)
        }
      } else {
        console.error(`  ❌ 账号 ${account.id} cookie 失效！nav.code=${nav?.code} msg=${nav?.message || ''}`)
        console.error(`  ⚠️ applyAccount 仍会写入 credentials.json，但子进程用了会报错。请在 Web UI 更新该账号的 cookie`)
      }
    } catch (e) {
      console.error(`  ⚠️ 账号 ${account.id} cookie 预检网络失败: ${e.message}`)
    }
  }

  if (changed) {
    const credsBefore = readJson(CREDS_FILE, null)
    writeJson(CREDS_FILE, creds)
    auditCookieWrite('scheduler/applyAccount', { credsBefore, credsAfter: creds, note: `account=${account.id}` })
  }
  return changed
}

export async function switchToAccount(accountId) {
  const a = readAccounts()
  const acc = a.accounts.find(x => x.id === accountId)
  if (!acc) { console.error(`[accounts] 找不到账号: ${accountId}`); return false }
  const changed = await applyAccount(acc)
  a.activeId = accountId
  writeAccounts(a)
  console.log(`🔑 切换账号 → ${acc.label || acc.id}${changed ? '（已更新 credentials.json）' : '（已在当前活跃）'}`)
  return true
}

export async function restoreDefaultAccount() {
  const a = readAccounts()
  if (!a.defaultId) return false
  const acc = a.accounts.find(x => x.id === a.defaultId)
  if (!acc) return false
  const changed = await applyAccount(acc)
  a.activeId = a.defaultId
  writeAccounts(a)
  console.log(`🔑 恢复默认账号 → ${acc.label || acc.id}${changed ? '（已更新 credentials.json）' : '（已在当前活跃）'}`)
  return true
}

export function getActiveAccount() {
  const a = readAccounts()
  if (!a.activeId && a.defaultId) return a.defaultId
  return a.activeId || null
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}
function writeJson(file, obj) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n')
  } catch {}
}
// 任务结果写进 whale-log：Web UI 的日记时间线能直接看到，也方便事后追溯
function appendEvent(entry) {
  try {
    fs.appendFileSync(PATHS.whaleLogFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
  } catch {}
}

export function getTasks() {
  const list = readJson(TASKS_FILE, [])
  if (!Array.isArray(list)) return []
  return list.filter(t => t && t.enabled !== false)
}
export function setTasks(list) { writeJson(TASKS_FILE, list) }

export function getState() { return readJson(STATE_FILE, {}) }
export function setState(s) { writeJson(STATE_FILE, s) }

function todayStr() { return new Date().toLocaleDateString('sv-SE') }
function dayOfWeek() { return new Date().getDay() }
function nowHHMM() {
  const d = new Date()
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}
function parseHHMM(s) {
  const [h, m] = String(s).split(':').map(Number)
  return h * 60 + (m || 0)
}
function nowMinutes() {
  const d = new Date()
  return d.getHours() * 60 + d.getMinutes()
}

export function checkTasks() {
  const tasks = getTasks()
  const state = getState()
  const today = todayStr()
  const dow = dayOfWeek()
  const cur = nowMinutes()
  const triggered = []

  for (const t of tasks) {
    if (t.enabled === false) continue
    if (Array.isArray(t.day) && t.day.length > 0 && !t.day.includes(dow)) continue
    if (typeof t.day === 'number' && t.day !== dow) continue
    const trigger = parseHHMM(t.time) - (Number(t.leadMin) || 0)
    if (cur < trigger) continue
    const key = t.id || t.name
    if (state[key] && state[key].date === today) continue
    triggered.push(t)
  }

  return triggered
}

// ── 任务前 Cookie 预检 ─────────────────────────────────────────────
// 目的：任务触发前 60 分钟先看一眼执行账号的 Cookie，失效就提前告警，
// 而不是等到任务时间点才发现被跳过（2026-11-20 罗小黑就吃了这个亏）。
function taskRunsToday(t, dow) {
  if (Array.isArray(t.day) && t.day.length > 0 && !t.day.includes(dow)) return false
  if (typeof t.day === 'number' && t.day !== dow) return false
  return true
}

async function navCheckAccount(acc) {
  const cookie = `SESSDATA=${acc.sessdata || ''}; bili_jct=${acc.bili_jct || acc.biliJct || ''}; buvid3=${acc.buvid3 || ''}; buvid4=${acc.buvid4 || ''}; DedeUserID=${acc.dede_user_id || acc.mid || ''}`
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  return (await fetch('https://api.bilibili.com/x/web-interface/nav', {
    headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', cookie },
  })).json()
}

export async function precheckUpcomingTasks() {
  const tasks = getTasks()
  const today = todayStr()
  const dow = dayOfWeek()
  const cur = nowMinutes()
  const accounts = readAccounts()
  const st = readJson(PRECHECK_FILE, {})
  const bucket = st[today] || (st[today] = {})
  let changed = false

  for (const t of tasks) {
    if (!taskRunsToday(t, dow)) continue
    const trigger = parseHHMM(t.time) - (Number(t.leadMin) || 0)
    if (cur < trigger - PRECHECK_LEAD_MIN || cur >= trigger) continue
    const key = t.id || t.name
    if (bucket[key]) continue

    // 任务本身和每个阶段都可能指定账号，逐个检查
    const ids = [...new Set([t.accountId, ...(Array.isArray(t.stages) ? t.stages.map(s => s?.accountId) : [])].filter(Boolean))]
    const targets = (ids.length ? ids : [accounts.defaultId]).map(id => ({ id, acc: accounts.accounts.find(x => x.id === id) }))

    bucket[key] = { at: new Date().toISOString(), accounts: {} }
    changed = true

    for (const { id, acc } of targets) {
      if (!acc || !acc.sessdata) continue
      try {
        const nav = await navCheckAccount(acc)
        const ok = nav?.code === 0 && !!nav?.data?.isLogin
        bucket[key].accounts[id] = { ok, code: nav?.code }
        const left = trigger - cur
        if (!ok) {
          console.error(`⛔ 预检：任务「${t.name}」将在 ${left} 分钟后执行，但账号 ${id} Cookie 已失效（nav.code=${nav?.code}）`)
          appendEvent({
            kind: 'task-alert',
            event: 'cookie-precheck-fail',
            note: `⚠️ 任务「${t.name}」还剩 ${left} 分钟触发，但账号 ${id} 的 Cookie 已失效（code=${nav?.code}），请提前更新`,
          })
        } else {
          console.log(`✅ 预检：任务「${t.name}」账号 ${id} Cookie 有效（${nav.data.uname}）`)
          appendEvent({
            kind: 'task-alert',
            event: 'cookie-precheck-ok',
            note: `任务「${t.name}」预检通过：账号 ${id} Cookie 有效（${left} 分钟后执行）`,
          })
        }
      } catch (e) {
        bucket[key].accounts[id] = { ok: null, error: e.message }
        appendEvent({ kind: 'task-alert', event: 'cookie-precheck-error', note: `任务「${t.name}」Cookie 预检网络失败：${e.message}` })
      }
    }
  }

  if (changed) {
    // 只保留最近 7 天，避免文件无限增长
    const keep = Object.keys(st).sort().slice(-7)
    for (const k of Object.keys(st)) if (!keep.includes(k)) delete st[k]
    writeJson(PRECHECK_FILE, st)
  }
}

export function markDone(taskId, note) {
  const state = getState()
  state[taskId] = { date: todayStr(), time: nowHHMM(), status: 'done' }
  if (note) state[taskId].note = String(note).slice(0, 200)
  setState(state)
}

export function markFail(taskId, err) {
  const state = getState()
  state[taskId] = { date: todayStr(), time: nowHHMM(), status: 'fail', error: String(err || '').slice(0, 200) }
  setState(state)
}

export function markSkip(taskId, note) {
  const state = getState()
  state[taskId] = { date: todayStr(), time: nowHHMM(), status: 'skip' }
  if (note) state[taskId].note = String(note).slice(0, 200)
  setState(state)
}

// comment-guard 预检查（与 run-task-direct.loadGuardForTask 对齐，避免两处逻辑漂移）
function checkGuardSkip(aid) {
  if (!aid) return null
  const bjToday = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
  const bjHour = new Date(Date.now() + 8 * 3600 * 1000).getUTCHours()
  const guardFile = path.join(DATA_DIR, 'comment-guard.json')
  let g = {}
  try { g = JSON.parse(fs.readFileSync(guardFile, 'utf8'))?.[aid] || {} } catch { return null }
  if (g.pauseUntil && g.pauseUntil >= bjToday) return `⛔ 账号(${aid}) 静默养号中（至 ${g.pauseUntil}），跳过任务`
  if (g.blocked === true) return `⛔ 账号(${aid}) 今日评论已熔断，跳过任务`
  if (bjHour < 9 || bjHour >= 22) return `🌙 非活跃时段（09:00-22:00），跳过任务`
  if (g.probeToday === true && bjHour < 9) return `🌙 账号(${aid})探针期需 09:00 后放行，跳过任务`
  return null
}

// 任务侧熔断：评论被吞（exit 7 / exit9 复查判定被吞）后，写 blocked，让后续任务今日跳过
function blockAccount(aid, note) {
  if (!aid) return
  try {
    const f = path.join(DATA_DIR, 'comment-guard.json')
    let m = {}
    try { m = JSON.parse(fs.readFileSync(f, 'utf8')) } catch {}
    const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
    const g = m[aid] || {}
    g.date = today
    g.blocked = true
    g.success = false
    g.lastFailAt = Date.now()
    g.lastOpBy = aid
    g.lastOpTs = Date.now()
    if (note) g.note = String(note).slice(0, 120)
    m[aid] = g
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(f, JSON.stringify(m, null, 2))
    console.log(`🚫 已熔断账号(${aid})：${note || ''}`)
  } catch {}
}

function _runOneSpawn(scriptPath, args, logTag) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: process.cwd(),
      env: spawnEnv(),
    })
    let out = '', err = ''
    proc.stdout.on('data', d => { out += d.toString(); process.stdout.write(`[${logTag}] ${d}`) })
    proc.stderr.on('data', d => { err += d.toString(); process.stderr.write(`[${logTag}] ERR ${d}`) })
    proc.on('close', (code) => resolve({ code, out, err }))
    proc.on('error', (e) => resolve({ code: -1, err: String(e.message) }))
  })
}

async function _waitUntilHHMM(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number)
  const target = new Date()
  target.setHours(h, m, 0, 0)
  if (target < new Date()) {
    const tomorrow = new Date(target.getTime() + 86400_000)
    tomorrow.setHours(h, m, 0, 0)
    return new Promise(resolve => {
      const tick = () => { if (new Date() >= tomorrow) resolve(); else setTimeout(tick, 15_000) }
      tick()
    })
  }
  return new Promise(resolve => {
    const tick = () => { if (new Date() >= target) resolve(); else setTimeout(tick, 15_000) }
    tick()
  })
}

async function _runStage(stageTask, stageLabel) {
  if (stageTask.type === 'script') {
    const scriptPath = path.isAbsolute(stageTask.script) ? stageTask.script : path.join(process.cwd(), stageTask.script || '')
    const args = String(stageTask.args || '').split(/\s+/).filter(Boolean)
    console.log(`📜 ${stageLabel} → ${scriptPath} ${args.join(' ')}`)
    return _runOneSpawn(scriptPath, [scriptPath, ...args], `script ${stageLabel}`)
  }

  const hasTemplate = !!(stageTask.template && String(stageTask.template).trim())
  const script = path.join(process.cwd(), 'src', hasTemplate ? 'run-task-direct.mjs' : 'run-task.mjs')
  if (hasTemplate) stageTask._direct = true

  return _runOneSpawn(script, [script, JSON.stringify(stageTask)], `task ${stageLabel}`)
}

export async function runTask(task) {
  const taskKey = task.id || task.name
  const stages = (Array.isArray(task.stages) && task.stages.length > 0) ? task.stages : [null]

  const hadAccountSwitch = !!task.accountId && getActiveAccount() !== task.accountId
  const restoreTo = task.recoveryAccountId || null
  const results = []
  let rpidLast = ''

  try {
    // 写任务锁：执行期间 follow-await 冻结节奏评论（防串号）
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true })
      fs.writeFileSync(TASK_LOCK_FILE, JSON.stringify({
        name: task.name, accountId: task.accountId || getActiveAccount() || '', startedAt: Date.now(),
      }))
    } catch {}

    if (hadAccountSwitch) {
      console.log(`🎯 任务 [${task.name}] 指定账号 ${task.accountId}，先切换...`)
      await switchToAccount(task.accountId)
    }

    for (let i = 0; i < stages.length; i++) {
      const stage = stages[i]
      const stageLabel = stages.length > 1
        ? `${task.name} · 阶段${i + 1}${stage?.name ? ' [' + stage.name + ']' : ''}`
        : task.name

      let stageTask = { ...task }
      if (stage) {
        stageTask = { ...task, ...stage }
        if (stage.trigger && /^\d{1,2}:\d{2}$/.test(stage.trigger)) {
          console.log(`⏳ ${stageLabel} 等待 ${stage.trigger} ...`)
          await _waitUntilHHMM(stage.trigger)
        }
        if (stage.accountId && stage.accountId !== getActiveAccount()) {
          await switchToAccount(stage.accountId)
        }
      }

      if (hadAccountSwitch) {
        console.log(`🎯 执行 ${stageLabel} (账号=${getActiveAccount()})`)
      }

      // comment-guard 预检查：与 run-task-direct 的 loadGuardForTask 对齐
      // 避免子进程启动后才被拦，事件日志里也明确记录跳过原因
      const guardSkip = checkGuardSkip(getActiveAccount())
      if (guardSkip) {
        console.log(`${guardSkip}`)
        markSkip(taskKey, `${stageLabel} ${guardSkip}`)
        appendEvent({ kind: 'task-result', event: 'task-skip', note: `${guardSkip}`.slice(0, 120) })
        return { code: 0, results }  // guard 拦的不算失败
      }

      const result = await _runStage(stageTask, stageLabel)
      results.push({ stage: i, code: result.code })
      // 落盘 rpid：影子评论事后无法用 reply/main 定位，只能拿 rpid 回查 reply/reply
      const stageRpid = (String(result.out || '').match(/rpid=(\d+)/) || [])[1] || ''
      const rpidTag = stageRpid ? ` · rpid=${stageRpid}` : ''
      if (stageRpid) rpidLast = stageRpid

      if (result.code !== 0) {
        if (result.code === 8) {
          console.error(`⛔ ${stageLabel} 跳过：账号 Cookie 已失效（未登录），请到 Web UI 重新登录后再执行`)
          markFail(taskKey, `${stageLabel} 账号未登录（Cookie 失效）`)
          appendEvent({ kind: 'task-result', event: 'task-fail', note: `任务「${stageLabel}」失败：Cookie 已失效，已被跳过`.slice(0, 120) })
          return { code: result.code, results }
        }
        if (result.code === 9) {
          console.error(`⚠️ ${stageLabel} 评论已发出但公开列表不可达，无法验证公开性（IP 限流/网络异常，非假成功）${rpidTag}`)
          // exit 9 也要落 rpid：否则事后无法回查这条评论到底公开没有（2026-11-27 踩坑）
          markFail(taskKey, `${stageLabel} 已发出但无法验证公开性（exit 9）${rpidTag}`)
          appendEvent({ kind: 'task-result', event: 'task-fail', note: `任务「${stageLabel}」已发出但无法验证公开性（exit 9）${rpidTag}`.slice(0, 120) })
          return { code: result.code, results }
        }
        if (result.code === 7) {
          // 评论被吞（含 exit9 复查判定被吞）：熔断账号，避免 24h 后继续无脑撞墙
          const aid = getActiveAccount()
          console.error(`🚫 ${stageLabel} 评论被吞（exit 7）${rpidTag} → 熔断账号(${aid})，后续任务今日跳过`)
          blockAccount(aid, `${stageLabel} 评论被吞 exit7`)
          markFail(taskKey, `${stageLabel} 评论被吞（exit 7）${rpidTag}`)
          appendEvent({ kind: 'task-result', event: 'task-fail', note: `任务「${stageLabel}」评论被吞（exit 7），已熔断账号 ${aid}${rpidTag}`.slice(0, 120) })
          return { code: result.code, results }
        }
        console.error(`❌ ${stageLabel} 失败 (exit ${result.code})`)
        markFail(taskKey, `${stageLabel} exit ${result.code}${rpidTag}`)
        appendEvent({ kind: 'task-result', event: 'task-fail', note: `任务「${stageLabel}」失败（exit ${result.code}）${rpidTag}`.slice(0, 120) })
        return { code: result.code, results }
      }
    }

    markDone(taskKey, rpidLast ? `rpid=${rpidLast}` : '')
    appendEvent({ kind: 'task-result', event: 'task-done', note: `任务「${task.name}」完成 · 账号=${getActiveAccount() || 'default'}${rpidLast ? ' · rpid=' + rpidLast : ''}`.slice(0, 120) })
    console.log(`✅ 任务 [${task.name}] 全部阶段完成`)
    return { code: 0, results }
  } catch (e) {
    markFail(taskKey, e.message)
    appendEvent({ kind: 'task-result', event: 'task-fail', note: `任务「${task.name}」异常：${e.message}`.slice(0, 120) })
    console.error(`💥 任务 [${task.name}] 异常:`, e.message)
    return { code: -1, error: e.message, results }
  } finally {
    // 释放任务锁：先删锁，再恢复账号，follow-await 立刻可以恢复节奏评论
    try { fs.unlinkSync(TASK_LOCK_FILE) } catch {}
    if (hadAccountSwitch || restoreTo) {
      const target = restoreTo || readAccounts().defaultId
      if (target && getActiveAccount() !== target) {
        console.log(`🔄 任务结束，恢复账号 → ${target}`)
        await restoreDefaultAccount()
      }
    }
  }
}

let running = false
let followProc = null
let followStopped = false

// 每天 09:00 之后生成一次任务简报（写文件 + 记 whale-log），防止 Cookie 过期/任务漏跑没人发现
const BRIEF_STATE_FILE = path.join(DATA_DIR, 'task-brief-state.json')
async function maybeDailyTaskBrief() {
  const now = new Date()
  const today = now.toLocaleDateString('sv-SE')
  if (now.getHours() * 60 + now.getMinutes() < 9 * 60) return
  const briefState = readJson(BRIEF_STATE_FILE, {})
  if (briefState.date === today) return

  const brief = await buildTaskBrief(now)
  const report = writeBriefReport(brief)
  const s = brief.summary
  const head = `任务简报：${s.total} 个任务 ✅${s.ok} ❌${s.fail} 漏跑${s.missed} · Cookie异常${s.cookieIssues}`
  const extra = brief.alerts.length ? `｜${brief.alerts[0]}` : ''
  appendEvent({
    kind: 'task-brief',
    event: 'daily-task-brief',
    note: (head + extra).slice(0, 160),
    report: report || '',
  })
  writeJson(BRIEF_STATE_FILE, { date: today, at: now.toISOString(), report: report || '', alerts: brief.alerts.length })
  console.log(`📋 任务简报已生成${report ? ` → ${report}` : ''}`)
}

export function startScheduler() {
  if (running) return
  running = true
  console.log(`⏰ 定时调度器启动（每 60s 扫一次任务表）`)
  setInterval(async () => {
    if (runTask._active) return
    const tasks = checkTasks()
    if (tasks.length === 0) return
    runTask._active = true
    try {
      for (const t of tasks) {
        console.log(`🎯 触发任务: ${t.name} @ ${nowHHMM()}`)
        await runTask(t)
      }
    } finally {
      runTask._active = false
    }
  }, 60 * 1000)

  setTimeout(() => { maybeDailyTaskBrief().catch(e => console.error(`[task-brief] ${e.message}`)) }, 5_000)
  setInterval(() => { maybeDailyTaskBrief().catch(e => console.error(`[task-brief] ${e.message}`)) }, 60 * 1000)

  // 任务前 60 分钟预检执行账号的 Cookie，失效就提前告警
  setTimeout(() => { precheckUpcomingTasks().catch(e => console.error(`[precheck] ${e.message}`)) }, 10_000)
  setInterval(() => { precheckUpcomingTasks().catch(e => console.error(`[precheck] ${e.message}`)) }, 60 * 1000)
}

export function startFollowWatcher() {
  if (followProc) {
    console.log(`🎬 关注守望已在运行（pid ${followProc.pid}）`)
    return
  }
  const config = getJson('follow-config.json')
  if (!config.enabled) {
    console.log(`🎬 关注守望未启用（设置 follow-config.json 的 enabled=true）`)
    return
  }

  const interval = Math.max(180, Number(config.interval || 300))
  const onlyWl = config.onlyWhitelist ? '--only-whitelist' : ''
  const noCmt = config.noComment ? '--no-comment' : ''
  followStopped = false
  const script = path.join(process.cwd(), 'src', 'follow-await.mjs')

  console.log(`🎬 启动关注列表守望（每 ${interval}s 扫一次${onlyWl ? ' · 仅白名单' : ''}${noCmt ? ' · 养号模式(无评论)' : ''}）`)

  function launch() {
    if (followStopped) return
    const args = [script, '--interval', String(interval), onlyWl, noCmt].filter(Boolean)
    const p = spawn(process.execPath, args, {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: spawnEnv(),
    })
    p.stdout.on('data', d => process.stdout.write(d.toString()))
    p.stderr.on('data', d => process.stderr.write(d.toString()))
    p.on('close', (code) => {
      console.log(`🎬 守望进程退出（code=${code}）${followStopped ? '' : '，5 秒后重启...'}`)
      followProc = null
      if (!followStopped) setTimeout(launch, 5000)
    })
    p.on('error', (e) => {
      console.error(`🎬 守望进程启动失败: ${e.message}`)
      followProc = null
      if (!followStopped) setTimeout(launch, 15000)
    })
    followProc = p
  }

  launch()
}

export function stopFollowWatcher() {
  followStopped = true
  if (followProc) {
    followProc.kill('SIGTERM')
    followProc = null
    console.log(`🎬 已停止关注守望`)
  }
}

export function getFollowStatus() {
  return {
    running: !!followProc,
    pid: followProc?.pid || null,
  }
}

export function cleanupAll() {
  try { stopFollowWatcher() } catch {}
  if (typeof _agentChild !== 'undefined' && _agentChild) {
    try { _agentChild.kill('SIGTERM') } catch {}
    _agentChild = null
  }
  console.log(`\n🧹 已清理所有子进程`)
}

function getJson(name) {
  try { return JSON.parse(fs.readFileSync(path.join(
    path.join(os.homedir(), '.doubao-bot'), name
  ), 'utf8')) } catch { return {} }
}

export function getNextRun(task) {
  const state = getState()
  const key = task.id || task.name
  const todayDone = state[key]?.date === todayStr()
  if (todayDone) return null
  const trigger = parseHHMM(task.time) - (Number(task.leadMin) || 0)
  const cur = nowMinutes()
  if (trigger > cur) {
    const h = Math.floor(trigger / 60)
    const m = trigger % 60
    return `今天 ${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`
  }
  return null
}

let _syncProc = null
export function spawnFollowSync(dailyLimit = 20) {
  if (_syncProc) { console.log('sync already running'); return false }
  const script = path.join(process.cwd(), 'tools', 'commands', 'follow-sync.mjs')
  const args = [script, '--go', '--daily', String(dailyLimit)]
  const p = spawn(process.execPath, args, { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], env: spawnEnv() })
  p.stdout.on('data', d => process.stdout.write(d.toString()))
  p.stderr.on('data', d => process.stderr.write(d.toString()))
  p.on('close', code => { console.log('sync exit code=' + code); _syncProc = null })
  _syncProc = p
  console.log('follow-sync spawned pid=' + p.pid)
  return true
}
export function getSyncStatus() { return { running: !!_syncProc, pid: _syncProc?.pid || null } }