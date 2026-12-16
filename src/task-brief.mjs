// 任务状况检查 + 事后简报
// 用途：定时/手动检查「账号 Cookie 是否还有效」「最近一次任务跑成什么样」「下一次任务什么时候触发」，
// 把结果汇总成一份人可读的简报。核心目标是提前发现 Cookie 过期、任务漏跑、评论假成功这类问题。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { PATHS } from './config.mjs'

const DATA_DIR = PATHS.dataDir
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json')
const STATE_FILE = path.join(DATA_DIR, 'scheduler-state.json')
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json')
const REPORT_DIR = path.join(DATA_DIR, 'reports')

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const DOW_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

// nav 查询放在子进程里执行：主进程 fetch 后立刻 exit 会触发 libuv 断言崩溃（Windows 上的老问题）
const NAV_JS = `
fetch('https://api.bilibili.com/x/web-interface/nav', {
  headers: {
    'user-agent': process.env.BILI_UA,
    referer: 'https://www.bilibili.com/',
    cookie: process.env.BILI_COOKIE,
  },
}).then(r => r.json()).then(j => console.log(JSON.stringify(j))).catch(() => console.log('{}'))
`

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

function pad(n) { return String(n).padStart(2, '0') }
function dateStr(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
function timeStr(d) { return `${pad(d.getHours())}:${pad(d.getMinutes())}` }
function hhmm(minutes) { return `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}` }

function triggerMinutes(task) {
  const [h, m] = String(task.time || '11:00').split(':').map(Number)
  return (h || 0) * 60 + (m || 0) - (Number(task.leadMin) || 0)
}

function taskDays(task) {
  const d = task.day
  if (Array.isArray(d)) return d.filter(x => typeof x === 'number')
  if (typeof d === 'number') return [d]
  return [0, 1, 2, 3, 4, 5, 6]
}

function dayLabel(task) {
  const ds = taskDays(task)
  if (!Array.isArray(task.day) && typeof task.day !== 'number') return '每天'
  return ds.map(d => DOW_NAMES[d] || String(d)).join('/')
}

// offset 天后的触发时刻（本地时间）；minutes 可能为负（提前量跨过 0 点）
function occurrenceAt(now, offset, minutes) {
  const normalized = ((minutes % 1440) + 1440) % 1440
  const dayShift = Math.floor(minutes / 1440)
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(normalized / 60), normalized % 60, 0, 0)
  d.setDate(d.getDate() + offset + dayShift)
  return d
}

function lastOccurrence(task, now) {
  const days = taskDays(task)
  const minutes = triggerMinutes(task)
  let best = null
  for (let off = 0; off >= -8; off -= 1) {
    const d = occurrenceAt(now, off, minutes)
    if (!days.includes(d.getDay())) continue
    if (d.getTime() > now.getTime()) continue
    if (!best || d.getTime() > best.getTime()) best = d
  }
  return best
}

function nextOccurrence(task, now) {
  const days = taskDays(task)
  const minutes = triggerMinutes(task)
  for (let off = 0; off <= 7; off += 1) {
    const d = occurrenceAt(now, off, minutes)
    if (!days.includes(d.getDay())) continue
    if (d.getTime() <= now.getTime()) continue
    return d
  }
  return null
}

function checkAccount(acc) {
  if (!acc || !acc.sessdata) return { ok: false, code: null, error: '没有 Cookie' }
  const cookie = `SESSDATA=${acc.sessdata}; bili_jct=${acc.bili_jct || acc.biliJct || ''}; buvid3=${acc.buvid3 || ''}`
  const r = spawnSync(process.execPath, ['-e', NAV_JS], {
    encoding: 'utf8',
    timeout: 25_000,
    env: { ...process.env, BILI_COOKIE: cookie, BILI_UA: UA },
  })
  let j = null
  try { j = JSON.parse(String(r.stdout || '').trim()) } catch {}
  if (!j || Object.keys(j).length === 0) return { ok: false, code: null, error: '登录态检查失败（网络异常/无返回）' }
  if (j.code === 0 && j.data?.isLogin) {
    return { ok: true, code: 0, uname: j.data.uname || '', mid: j.data.mid ?? '', money: j.data.money ?? null }
  }
  return {
    ok: false,
    code: j.code ?? null,
    error: j.code === -101 ? 'Cookie 已失效（账号未登录）' : (j.message || '登录态异常'),
  }
}

function diagnose(error, date) {
  const s = String(error || '')
  const m = s.match(/exit (\d+)/)
  const code = m ? Number(m[1]) : null
  // 2026-11-13 查清了公开性验证的判据问题：reply/reply 对影子评论也返回 state=0，
  // 不可靠；已改回 reply/main 公开列表（5 次重试）。此日期前的 exit 7 是判据误判所致，
  // 评论确实发出，但不保证公开可见（小号实测为影子评论）。
  if (code === 7 || s.includes('fake')) {
    const beforeFix = date && date <= '2026-11-13'
    return beforeFix
      ? '当时验证判据误判（reply/reply 对影子评论也返回 state=0）。评论确实发出，是否公开可见需匿名核实'
      : '评论在公开列表里看不到（已被影子屏蔽；验证已改回列表法，本次为真实失败）'
  }
  if (code === 8 || s.includes('Cookie 失效') || s.includes('账号未登录')) return 'Cookie 失效，任务被跳过'
  if (code === 9) return '评论已发出，但公开列表不可达，无法验证是否可见'
  if (code === 10) return '新一集未上线，为避免发到预告页/旧集，本次主动放弃（可稍后手动补发）'
  if (code === 11) return '目标只有预告片/花絮，按规则不评论'
  if (code === 1) return '番剧解析或发送失败（链接/接口异常）'
  if (code === 6) return 'B 站接口返回错误（code=6/非零）'
  if (code === -1) return '子进程异常退出'
  return s ? s.slice(0, 80) : ''
}

function buildAccounts() {
  const a = readJson(ACCOUNTS_FILE, { accounts: [] })
  const list = Array.isArray(a.accounts) ? a.accounts : []
  return list.map(acc => {
    const st = checkAccount(acc)
    return {
      id: acc.id,
      label: acc.label || acc.id,
      role: acc.role || '',
      mid: acc.mid ?? acc.uid ?? '',
      active: (a.activeId || a.defaultId) === acc.id,
      ...st,
    }
  })
}

export function buildTaskBrief(now = new Date()) {
  const tasks = readJson(TASKS_FILE, [])
  const state = readJson(STATE_FILE, {})
  const accounts = buildAccounts()

  const parsed = (Array.isArray(tasks) ? tasks : []).filter(t => t && t.enabled !== false).map(t => {
    const key = t.id || t.name
    const st = state[key]
    const last = lastOccurrence(t, now)
    const next = nextOccurrence(t, now)
    const expectedDate = last ? dateStr(last) : ''
    const matched = !!st && st.date === expectedDate

    let status = 'unknown'
    if (last) status = matched ? (st.status === 'fail' ? 'fail' : 'ok') : 'missed'
    // 今天已到点但没跑：明确标成漏跑
    if (last && !matched && last.getTime() <= now.getTime()) status = 'missed'

    return {
      id: key,
      name: t.name,
      enabled: t.enabled !== false,
      dayLabel: dayLabel(t),
      time: t.time || '11:00',
      leadMin: Number(t.leadMin) || 0,
      trigger: hhmm(triggerMinutes(t)),
      accountId: t.accountId || '',
      status,
      lastRun: st && st.date ? { date: st.date, time: st.time || '', status: st.status || '', error: st.error || '' } : null,
      expectedLast: expectedDate,
      expectedLastTime: last ? timeStr(last) : '',
      diagnosis: status === 'fail' || status === 'missed' ? diagnose(st?.error, st?.date) : '',
      next: next ? {
        date: dateStr(next),
        time: timeStr(next),
        minutesUntil: Math.round((next.getTime() - now.getTime()) / 60000),
        isToday: dateStr(next) === dateStr(now),
        isTomorrow: dateStr(next) === dateStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)),
      } : null,
    }
  })

  const alerts = []
  for (const a of accounts) {
    if (!a.ok) alerts.push(`账号 ${a.label}（${a.id}）Cookie 异常：${a.error}`)
  }
  for (const t of parsed) {
    if (t.status === 'fail') alerts.push(`任务「${t.name}」最近一次失败：${t.diagnosis}`)
    if (t.status === 'missed') alerts.push(`任务「${t.name}」漏跑：计划 ${t.expectedLast} ${t.expectedLastTime} 没有执行`)
    if (t.next && t.next.isToday && t.next.minutesUntil <= 180 && accounts.some(a => !a.ok)) {
      alerts.push(`任务「${t.name}」将在今天 ${t.next.time} 触发，但存在失效 Cookie`)
    }
  }

  const summary = {
    ok: parsed.filter(t => t.status === 'ok').length,
    fail: parsed.filter(t => t.status === 'fail').length,
    missed: parsed.filter(t => t.status === 'missed').length,
    cookieIssues: accounts.filter(a => !a.ok).length,
    total: parsed.length,
  }

  return {
    generatedAt: now.toISOString(),
    generatedLocal: `${dateStr(now)} ${timeStr(now)}（${DOW_NAMES[now.getDay()]}）`,
    accounts,
    tasks: parsed,
    alerts,
    summary,
  }
}

function statusIcon(status) {
  if (status === 'ok') return '✅'
  if (status === 'fail') return '❌'
  if (status === 'missed') return '⚠️'
  return '❔'
}

function nextText(n) {
  if (!n) return '无后续计划'
  const when = n.isToday ? '今天' : n.isTomorrow ? '明天' : n.date
  const mins = n.minutesUntil
  const days = Math.floor(mins / 1440)
  const remain = days >= 1
    ? `${days} 天 ${Math.floor((mins % 1440) / 60)} 小时后`
    : mins >= 60
      ? `${Math.floor(mins / 60)} 小时 ${mins % 60} 分后`
      : `${mins} 分钟后`
  return `${when} ${n.time}（${remain}）`
}

export function renderMarkdown(brief) {
  const lines = []
  lines.push(`# 任务状况简报 · ${brief.generatedLocal}`)
  lines.push('')
  lines.push(`汇总：${brief.summary.total} 个任务 · ✅ ${brief.summary.ok} / ❌ ${brief.summary.fail} / ⚠️ 漏跑 ${brief.summary.missed} · Cookie 异常 ${brief.summary.cookieIssues}`)
  lines.push('')

  lines.push('## 🍪 账号登录态')
  for (const a of brief.accounts) {
    const icon = a.ok ? '✅' : '❌'
    const who = a.ok ? `${a.uname || '?'} (mid=${a.mid || '?'})` : a.error
    lines.push(`- ${icon} ${a.label}（${a.id}）${a.active ? ' · 当前活跃' : ''}：${who}`)
  }
  if (brief.accounts.length === 0) lines.push('- （没有账号配置）')
  lines.push('')

  lines.push('## 📋 任务')
  for (const t of brief.tasks) {
    const who = t.accountId ? ` · 账号 ${t.accountId}` : ''
    lines.push(`### ${statusIcon(t.status)} ${t.name}`)
    lines.push(`- 计划：${t.dayLabel} ${t.time}（提前 ${t.leadMin} 分钟，实际触发 ${t.trigger}）${who}`)
    if (t.lastRun) {
      lines.push(`- 最近一次：${t.lastRun.date} ${t.lastRun.time} · ${t.lastRun.status === 'fail' ? '❌ 失败' : '✅ 完成'}`)
    } else {
      lines.push(`- 最近一次：无记录`)
    }
    if (t.status === 'missed') lines.push(`- ⚠️ 漏跑：应于 ${t.expectedLast} ${t.expectedLastTime} 触发，但没有执行记录`)
    if (t.diagnosis) lines.push(`- 原因：${t.diagnosis}`)
    lines.push(`- 下一次：${nextText(t.next)}`)
    lines.push('')
  }

  if (brief.alerts.length) {
    lines.push('## ⚠️ 需要处理')
    for (const a of brief.alerts) lines.push(`- ${a}`)
  } else {
    lines.push('## ✅ 没有发现需要处理的问题')
  }
  lines.push('')
  lines.push('> 提示：Cookie 失效时任务会直接跳过（exit 8），不会把失败算到评论熔断里。重新登录后再手动补跑即可。')
  return lines.join('\n')
}

export function writeBriefReport(brief) {
  try {
    fs.mkdirSync(REPORT_DIR, { recursive: true })
    const p = path.join(REPORT_DIR, `task-brief-${dateStr(new Date(brief.generatedAt))}.md`)
    fs.writeFileSync(p, renderMarkdown(brief) + '\n')
    return p
  } catch {
    return null
  }
}
