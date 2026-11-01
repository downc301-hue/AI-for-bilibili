import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveBangumi, parseSeasonId } from '../tools/commands/bangumi.mjs'
import { pickMeme, uploadMeme, sendCommentDirect } from '../tools/lib/at-reply.mjs'
import { loadCreds } from '../tools/lib/creds.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const BILI_MJS = path.join(ROOT, 'tools', 'bili.mjs')
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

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
  const cookie = `SESSDATA=${c.sessdata}; bili_jct=${c.bili_jct}; buvid3=${c.buvid3 || ''}`
  const r = spawnSync(process.execPath, ['-e', NAV_JS], {
    encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, BILI_COOKIE: cookie, BILI_UA: UA },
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

function runBili(args) {
  const result = spawnSync(process.execPath, [BILI_MJS, ...args], {
    encoding: 'utf8', timeout: 120_000, cwd: ROOT, env: process.env,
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
  for (const [k, v] of Object.entries(vars)) {
    msg = msg.replace(new RegExp('\\{' + k + '\\}', 'g'), String(v || ''))
  }
  return msg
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

  const who = checkLogin()
  if (who === false) return
  if (who) console.log(`   👤 账号: ${who.uname} (mid=${who.mid}, level=${who.level_info?.current_level ?? '?'})`)

  let bv = ''
  let bangumiInfo = null

  const ps = parseSeasonId(task.targetUrl)
  if (ps) {
    console.log(`   🔗 检测到番剧 ${ps.type}=${ps.id}，解析最新正片...`)
    const r = await resolveBangumi(task.targetUrl)
    if (!r.ok) {
      console.error(`   ❌ 番剧解析失败: ${r.error}`)
      process.exit(1)
    }
    bv = r.latest.bvid
    bangumiInfo = r
    console.log(`   ✅ 《${r.title}》第${r.latest.index || r.latest.title || '?'}集 → ${bv}`)
  } else if (task.targetUrl) {
    const bvMatch = task.targetUrl.match(/(BV[\w]+)/)
    if (bvMatch) {
      bv = bvMatch[1]
      console.log(`   ✅ 从链接提取 BV: ${bv}`)
    } else {
      console.error(`   ❌ 无法从链接提取 BV 号: ${task.targetUrl}`)
      process.exit(1)
    }
  } else {
    console.error(`   ❌ 任务没有 targetUrl`)
    process.exit(1)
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
  let message = await expandMessage(task.template || '前排占位~', vars)
  if (task.ownerRef && !message.includes('@') && !message.includes(task.ownerRef)) {
    message = message + ` @${task.ownerRef} 来看呀`
  }
  message = message.replace(/"/g, '「').slice(0, 900)

  console.log(`\n   📝 评论内容: ${message.slice(0, 120)}${message.length > 120 ? '...' : ''}`)

  let pictures = null
  let memeName = ''
  if (task.noMeme) {
    console.log(`   🎨 表情包已关闭（noMeme=true）→ 纯文字发送`)
  } else {
    try {
      const meme = pickMeme((task._title || '') + ' ' + message, message)
      const pic = await uploadMeme(meme.file)
      if (pic?.img_src) {
        pictures = pic
        memeName = meme.name
        console.log(`   🎨 匹配表情: ${meme.name} (${meme.file}) → 已上传图床`)
      }
    } catch (e) {
      console.log(`   🎨 表情上传失败，降级纯文字：${String(e.message).slice(0, 80)}`)
    }
  }

  let result
  if (pictures) {
    console.log(`   📤 带图发送中...`)
    const j = await sendCommentDirect({ aid, bvid: bv, message, pictures })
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
      else if (vblocked) result.code = 9
    } else {
      console.log(`   ⚠️ 带图被拒(${code}: ${msg})，降级纯文字...`)
      result = runBili(['comment', '--oid', aid, '--bvid', bv, '--message', message, '--go', '--auto'])
    }
  } else {
    console.log(`   📤 纯文字发送中...`)
    result = runBili(['comment', '--oid', aid, '--bvid', bv, '--message', message, '--go', '--auto'])
  }
  console.log(result.out.split('\n').map(l => '   ' + l).join('\n'))
  if (result.err) console.log(result.err.split('\n').map(l => '   ERR: ' + l).join('\n'))

  if (result.code !== 0 && result.code !== 7 && result.code !== 9) {
    console.error(`\n   ❌ 发送失败（exit ${result.code}）`)
    process.exit(result.code)
  } else if (result.code === 7) {
    console.error(`\n   ⚠️ 评论被风控/假成功（exit 7）`)
    process.exit(7)
  } else if (result.code === 9) {
    console.error(`\n   ⚠️ 已发出但公开列表不可达，无法验证公开性（exit 9，非假成功，不计熔断）`)
    process.exit(9)
  }
}

main().catch(e => {
  console.error('   💥 异常:', e.message)
  process.exit(1)
})