// 浏览器传输层：用本机常驻的 bsk CLI 驱动真实 Edge 发评论，绕开 Node fetch API 的风控。
// 背景（2026-12-06/07）：同一账号 API 发评被影子屏蔽，浏览器模拟手动可公开 → 瓶颈在请求路径。
// 已验证（2026-12-07 BV1sXCGzqEUo）：bsk click 真实鼠标点评论框即可激活编辑态，无需人工；
//   全流程 open → snapshot 定位 → click 评论框 → fill → click 发布 自动跑通，评论公开（第三方可见）。
// 关键经验：
//   - click/fill 用 ref + --observation（sync 顶层 observation_id）即可，bsk 派发真实鼠标事件。
//   - evaluate 严格要 observation/control-context，易失效 → 尽量不用；被动读 DOM 用 --unverified。
//   - 可见窗口下评论区自然加载，snapshot 即可定位，无需 evaluate 滚动。
// 仅依赖 bsk daemon 已连接并登录目标账号的 Edge（--browser 锁定，避免发到别的浏览器/账号）。
//
// 返回约定与 tools/commands/comment.mjs 对齐：
//   code 0  → 已发且匿名核验公开
//   code 7  → 已发但匿名核验被影子（触发熔断）
//   code 9  → 已发但无法核验（不触发熔断，上层会用 rpid 复查）
//   code 12 → 浏览器不在线 / 无法建立会话 / 编辑态未激活（跳过，不计熔断、不回退 API）
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

// 解析子进程输出里的公开性核验结果 → 数字状态（0 公开，非 0 异常，null 未判定）
// API 路径输出 `[state-check] state=0`；浏览器路径输出 `[state-check] state=visible|shadow|unknown`
export function parseVerifiedState(out) {
  const m = String(out || '').match(/\[state-check\] state=(-?\d+|visible|shadow|unknown)/)
  if (!m) return null
  if (m[1] === 'visible') return 0
  if (m[1] === 'shadow') return 7
  if (m[1] === 'unknown') return null
  return Number(m[1])
}

function runBsk(bskPath, args, { timeoutMs = 60_000 } = {}) {
  // Web 服务以 SYSTEM 身份运行，bsk 用 Windows Known Folder 定位 home 会落到 systemprofile，
  // 找不到用户的 daemon.json → 误报「无已连接的 Edge 浏览器」。显式指定 BSK_HOME 到真实用户的 .bsk。
  const home = process.env.USERPROFILE || process.env.HOME || homedir()
  const env = { ...process.env, BSK_HOME: process.env.BSK_HOME || join(home, '.bsk') }
  const r = spawnSync(bskPath, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, env })
  const stdout = String(r.stdout || '')
  const stderr = String(r.stderr || '')
  return { code: r.status ?? (r.error ? -1 : 0), stdout, stderr, error: r.error ? String(r.error) : '' }
}

function parseJsonish(text) {
  const t = String(text || '').trim()
  if (!t) return null
  try { return JSON.parse(t) } catch { return null }
}

// bsk daemon 被 host 重启后不会刷新 daemon.json 里的 pid，status 会直接报错退出，
// 结果被误判成“浏览器离线”（2026-12-07 31 条、12-12、12-14 均因此 exit 12）。
// 这里按报错里的真实 pid 自愈一次，再重试 status。
function healDaemonPid(text) {
  const m = /daemon\.json pid (\d+) does not match IPC daemon pid (\d+)/.exec(String(text || ''))
  if (!m) return false
  try {
    const f = join(homedir(), '.bsk', 'daemon.json')
    const j = JSON.parse(readFileSync(f, 'utf8'))
    j.pid = Number(m[2])
    writeFileSync(f, JSON.stringify(j, null, 2), 'utf8')
    return true
  } catch { return false }
}

// ── 浏览器在线 + 锁定 Edge 实例（避免发到 Chrome 主号）─────────────────
function findEdgeBrowser(bskPath) {
  try {
    let r = runBsk(bskPath, ['status', '--json'], { timeoutMs: 15_000 })
    let j = parseJsonish(r.stdout)
    if (!j || !Array.isArray(j.browsers)) {
      if (healDaemonPid(r.stdout + '\n' + r.stderr)) {
        r = runBsk(bskPath, ['status', '--json'], { timeoutMs: 15_000 })
        j = parseJsonish(r.stdout)
      }
    }
    const edge = (j?.browsers || []).find(b => b.browser_name === 'edge' && !b.unresponsive)
    return edge?.instance_id || null
  } catch { return null }
}

export function bskBrowserOnline(bskPath) {
  return !!findEdgeBrowser(bskPath)
}

// ── 快照：拿到带 @eN ref 的 VOM 文本（不需要 observation）─────────────
function snapshotText(bskPath, scope) {
  const r = runBsk(bskPath, ['snapshot', '--scope', scope, '--json', '--max-tokens', '14000'], { timeoutMs: 40_000 })
  const j = parseJsonish(r.stdout)
  if (j && typeof j.text === 'string') return j.text
  return r.stdout
}

// 定位评论输入框：textbox 行 ctx 含「想@的人」/「转发到我的动态」/「妙评」
function findCommentTextboxRef(text) {
  const re = /@e(\d+)\s+textbox\b[^\n]*?\[ctx:\s*([^\]]*)\]/g
  let m
  while ((m = re.exec(text)) !== null) {
    const ctx = m[2] || ''
    if (ctx.includes('想@的人') || ctx.includes('转发到我的动态') || ctx.includes('妙评')) return `@e${m[1]}`
  }
  return null
}

// 定位发布按钮：精确 button "发布"
function findPublishButtonRef(text) {
  const m = /@e(\d+)\s+button\s+"发布"/.exec(text || '')
  return m ? `@e${m[1]}` : null
}

// 子回复模式：定位目标评论（按作者昵称 + 正文片段）下方的「回复」按钮
// 快照结构（2026-12-26 实测）：
//   @e84 link "相逢翔风" ...
//   paragraph "当你不招人稀罕怎么办？"
//   @e88 button "回复" [ctx: 3小时前]
function findCommentReplyButtonRef(text, { author = '', content = '' } = {}) {
  if (!author) return null
  const esc = String(author).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const authorRe = new RegExp(`link\\s+"${esc}"`)
  const norm = (s) => String(s || '').replace(/\s+/g, '')
  const snippet = norm(String(content || '').replace(/@\S+/g, '')).slice(0, 8)
  const lines = String(text || '').split('\n')
  const hits = []
  for (let i = 0; i < lines.length; i++) {
    if (!authorRe.test(lines[i])) continue
    let ref = null
    for (let j = i; j < lines.length && j <= i + 30; j++) {
      const m = /@e(\d+)\s+button\s+"回复"/.exec(lines[j])
      if (m) { ref = `@e${m[1]}`; break }
      // 遇到下一位评论者的头像行，说明这条评论块结束
      if (j > i + 2 && /link "User avatar"/.test(lines[j])) break
    }
    if (!ref) continue
    const block = norm(lines.slice(Math.max(0, i - 4), Math.min(lines.length, i + 14)).join(''))
    hits.push({ ref, match: snippet ? block.includes(snippet) : true })
  }
  if (!hits.length) return null
  return (hits.find(h => h.match) || hits[0]).ref
}

// 子回复模式：点击「回复」后出现的回复输入框（placeholder 以「回复 @」开头）
function findReplyTextboxRef(text) {
  const m = /@e(\d+)\s+textbox\s+"回复 @/.exec(text || '')
  return m ? `@e${m[1]}` : null
}

// ── 动作原语 ────────────────────────────────────────────────────────
function syncObs(bskPath, scope) {
  const r = runBsk(bskPath, ['sync', '--scope', scope, '--json'], { timeoutMs: 20_000 })
  const j = parseJsonish(r.stdout)
  return j?.observation_id || null
}
// click/fill 用 ref + --observation：bsk 派发真实鼠标事件，组件认可
function clickRef(bskPath, scope, ref) {
  const o = syncObs(bskPath, scope)
  const a = ['click', '--scope', scope, '--ref', ref]
  if (o) a.push('--observation', o)
  return runBsk(bskPath, a, { timeoutMs: 25_000 })
}
function fillRef(bskPath, scope, ref, val) {
  const o = syncObs(bskPath, scope)
  const a = ['fill', '--scope', scope, '--ref', ref, '--value', val]
  if (o) a.push('--observation', o)
  return runBsk(bskPath, a, { timeoutMs: 30_000 })
}
// 被动读 DOM / 暂停视频 / 滚动：--unverified 跳过 observation 校验（新鲜会话控制上下文有效）
function evalU(bskPath, scope, expr) {
  return runBsk(bskPath, ['evaluate', '--scope', scope, '--unverified', expr], { timeoutMs: 25_000 })
}
// evalU 不加 --json：stdout 即 value 的序列化，直接 parse
function evalValue(bskPath, scope, expr) {
  return parseJsonish(evalU(bskPath, scope, expr).stdout) || null
}

// 发评收尾：先停播，再关闭该 scope 绑定的会话窗口（否则视频会留在 Agent Window 里继续播）
function stopAndCloseVideo(bskPath, scope) {
  try {
    evalU(bskPath, scope, `(()=>{const x=document.querySelector('video');if(x)try{x.pause()}catch(e){}return true})()`)
  } catch {}
  try {
    runBsk(bskPath, ['close', '--scope', scope, '--json'], { timeoutMs: 15_000 })
  } catch {}
}

// 静音保底（2026-12-28 主人要求：模拟播放必须静音，不能影响他用电脑）：
// 立刻把所有 video 设为 muted + 音量 0，并挂一个 250ms 定时器兜底，
// 防止 B 站播放器重建 video 元素 / 切集后恢复出声。
function muteAllVideos(bskPath, scope) {
  try {
    evalU(bskPath, scope, `(()=>{const f=()=>{document.querySelectorAll('video').forEach(x=>{try{if(!x.muted)x.muted=true;if(x.volume!==0)x.volume=0}catch(e){}})};f();if(!window.__bskMuteTimer)window.__bskMuteTimer=setInterval(f,250);return true})()`)
  } catch {}
}

// 完整播放：1.25x 静音真播，轮询到 95%/ended 算看完，软上限防超长死等。
// 2026-12-12 实测：窗口最小化 120s 内视频仍稳定 1.25x 播放，最小化不影响观看；
// 真正受影响的是「评论区懒加载」——页面 hidden 时不会加载，见下方可见性修复。
export async function watchVideoFull(bskPath, scope, { rate = 1.25, maxMs = 20 * 60 * 1000, targetRatio = 0.95 } = {}) {
  // 等 video 元素出现
  let v = null
  for (let i = 0; i < 10; i++) {
    v = evalValue(bskPath, scope, `(()=>{const x=document.querySelector('video');return x?{dur:x.duration||0,ct:x.currentTime||0,paused:x.paused}:null})()`)
    if (v) break
    await sleep(1500)
  }
  if (!v) return { ok: false, error: 'video-not-found', watchedSec: 0 }
  const dur = Number(v.dur) || 0
  // 静音兜底 + 设静音/音量0 + 倍速 + 真播（evaluate 写入 video 属性已验证生效）
  muteAllVideos(bskPath, scope)
  evalValue(bskPath, scope, `(()=>{const x=document.querySelector('video');if(x){x.muted=true;x.volume=0;x.playbackRate=${rate};x.play().catch(()=>{})}return true})()`)
  const start = Date.now()
  let lastCt = Number(v.ct) || 0
  let lastDur = dur
  let hiddenSince = 0
  while (Date.now() - start < maxMs) {
    await sleep(3000)
    const s = evalValue(bskPath, scope, `(()=>{const x=document.querySelector('video');if(!x)return null;return {ct:x.currentTime||0,dur:x.duration||0,ended:x.ended,paused:x.paused,muted:x.muted,volume:x.volume,rate:x.playbackRate,hidden:document.visibilityState==='hidden'}})()`)
    if (!s) return { ok: false, error: 'video-gone', watchedSec: Math.round(lastCt) }
    const ct = Number(s.ct) || 0
    const d = Number(s.dur) || lastDur || dur
    if (d > 0) lastDur = d
    // 播放器重建元素/恢复音量时立刻重新静音
    if (!s.muted || Number(s.volume) > 0) muteAllVideos(bskPath, scope)
    // 卡住/暂停恢复（窗口切后台或被其他逻辑暂停时，重新拉起）
    if (s.paused || ct <= lastCt) {
      evalValue(bskPath, scope, `(()=>{const x=document.querySelector('video');if(x){x.muted=true;x.volume=0;x.playbackRate=${rate};x.play().catch(()=>{})}return true})()`)
    }
    lastCt = ct
    if (s.ended || (d > 0 && ct / d >= targetRatio)) {
      return { ok: true, watchedSec: Math.round(ct), duration: Math.round(d), ended: !!s.ended }
    }
    // 页面持续 hidden（窗口被遮挡/最小化/锁屏）：视频和评论区都会停摆，别硬等 60 秒
    if (s.hidden) {
      if (!hiddenSince) hiddenSince = Date.now()
      else if (Date.now() - hiddenSince >= 6000) {
        evalValue(bskPath, scope, `(()=>{const x=document.querySelector('video');if(x)try{x.pause()}catch(e){}return true})()`)
        return { ok: false, error: 'page-hidden', watchedSec: Math.round(ct), duration: Math.round(lastDur) }
      }
    } else hiddenSince = 0
    // 2026-12-20 实测：页面 hidden/播放器没起来时 currentTime 一直是 0、duration 也读不到，
    // 死等软上限（20 分钟）只会拖慢整条评论。60 秒完全没开始播放就提前放弃观看。
    if (Date.now() - start > 60_000 && ct <= 0.5) {
      evalValue(bskPath, scope, `(()=>{const x=document.querySelector('video');if(x)try{x.pause()}catch(e){}return true})()`)
      return { ok: false, error: 'video-not-playing', watchedSec: Math.round(ct), duration: Math.round(lastDur) }
    }
  }
  // 软上限到：停止播放，继续发评（不阻断）
  evalValue(bskPath, scope, `(()=>{const x=document.querySelector('video');if(x)try{x.pause()}catch(e){}return true})()`)
  return { ok: true, watchedSec: Math.round(lastCt), duration: Math.round(lastDur), timedOut: true }
}

// ── 从页面组件 state 读刚发评论的 rpid（--unverified，失败则空）─────────
function readNewRpid(bskPath, scope, botMid, needle) {
  const expr = `(()=>{
    const h=document.querySelector('bili-comments'); if(!h) return '[]';
    const out=[];
    const wr=n=>{ if(!n)return; try{ const d=n.__data; if(d&&d.rpid){ out.push({rpid:String(d.rpid),mid:String(d.mid||(d.member&&d.member.mid)||''),msg:String((d.content&&d.content.message)||d.message||'').slice(0,40)}); } }catch{} if(n.shadowRoot)wr(n.shadowRoot); if(n.childNodes)n.childNodes.forEach(wr); };
    wr(h);
    return JSON.stringify(out.slice(0,15));
  })()`
  const r = evalU(bskPath, scope, expr)
  const items = parseJsonish(r.stdout.trim()) || []
  const midStr = String(botMid || '')
  const needleStr = String(needle || '').slice(0, 6)
  let hit = items.find(x => midStr && x.mid === midStr && x.msg.includes(needleStr))
  if (!hit) hit = items.find(x => x.mid === midStr)
  if (!hit && needleStr) hit = items.find(x => x.msg.includes(needleStr))
  return hit ? hit.rpid : ''
}

// ── 匿名核验公开性（无 cookie；限流 -352 → unknown）───────────────────
export async function checkPublic(aid, rpid, botMid, needle, replyType = 1) {
  const headers = { 'user-agent': UA, referer: 'https://www.bilibili.com/' }
  let reachable = false, found = false
  const rpidStr = String(rpid || '')
  const needleStr = String(needle || '').slice(0, 6)
  const hit = (list) => {
    for (const x of list) {
      if (rpidStr && String(x.rpid) === rpidStr) return true
      if (botMid && String(x.member?.mid) === String(botMid) && needleStr && String(x.content?.message || '').includes(needleStr)) return true
    }
    return false
  }
  // 专栏/图文走老分页接口（type=12 不支持 reply/main 的 mode/next 游标）
  if (Number(replyType) !== 1) {
    for (let p = 1; p <= 8; p++) {
      try {
        const res = await fetch(`https://api.bilibili.com/x/v2/reply?type=${Number(replyType)}&oid=${aid}&sort=2&pn=${p}&ps=20`, { headers })
        const j = await res.json()
        if (j.code !== 0) break
        reachable = true
        const list = j.data?.replies || []
        if (hit(list)) { found = true; break }
        if (!list.length) break
      } catch { break }
      await sleep(300)
    }
    if (found) return 'visible'
    return reachable ? 'shadow' : 'unknown'
  }
  for (const mode of [2, 0, 3]) {
    let next = 0
    // mode=2 是最新评论（刚发的评论在这里最先出现，多翻几页）；0/3 只做兜底，少翻几页缩短轮询耗时
    const maxPages = mode === 2 ? 8 : 3
    for (let p = 0; p < maxPages; p++) {
      try {
        const res = await fetch(`https://api.bilibili.com/x/v2/reply/main?type=1&oid=${aid}&mode=${mode}&next=${next}&ps=20&plat=1`, { headers })
        const j = await res.json()
        if (j.code !== 0) break
        reachable = true
        const list = j.data?.replies || []
        for (const x of list) {
          if (rpidStr && String(x.rpid) === rpidStr) { found = true; break }
          if (!found && botMid && String(x.member?.mid) === String(botMid) && needleStr && String(x.content?.message || '').includes(needleStr)) { found = true; break }
        }
        if (found) break
        if (j.data?.cursor?.is_end) break
        next = j.data?.cursor?.next
        if (!next) break
      } catch { break }
      await sleep(300)
    }
    if (found) break
  }
  if (found) return 'visible'
  if (reachable) return 'shadow'
  return 'unknown'
}

// ── 匿名核验子回复公开性（无 cookie；reply/reply 只返回公开可见的楼中楼）──
// 2026-12-26 实测：API 直发的子回复在 Cookie 视角 state=17（仅自己可见），匿名 reply/reply 返回 0 条；
// 浏览器模拟发出的子回复应能被匿名 reply/reply 查到。
export async function checkPublicChild(aid, root, rpid, botMid, needle) {
  const headers = { 'user-agent': UA, referer: 'https://www.bilibili.com/' }
  let reachable = false
  const rpidStr = String(rpid || '')
  const needleStr = String(needle || '').slice(0, 6)
  for (let p = 1; p <= 4; p++) {
    try {
      const res = await fetch(`https://api.bilibili.com/x/v2/reply/reply?type=1&oid=${aid}&root=${root}&pn=${p}&ps=20`, { headers })
      const t = await res.text()
      if (t.trimStart().startsWith('<')) break
      const j = JSON.parse(t)
      if (j.code !== 0) break
      reachable = true
      const list = j.data?.replies || []
      for (const x of list) {
        if (rpidStr && String(x.rpid) === rpidStr) return 'visible'
        if (botMid && String(x.member?.mid || x.mid) === String(botMid) && needleStr && String(x.content?.message || '').includes(needleStr)) return 'visible'
      }
      if (list.length < 20) break
    } catch { break }
    await sleep(300)
  }
  return reachable ? 'shadow' : 'unknown'
}

/**
 * 把 Edge 窗口真正激活到前台。
 * 背景（2026-12-14 实测）：窗口被遮挡或不在前台时，Chromium 把页面判为 hidden，
 * B 站评论区懒加载不触发 → snapshot 里根本没有 textbox → 只能 exit 12。
 * bsk 的 --focus 常被 Windows 前台锁拒绝，这里用 Alt 解锁 + AttachThreadInput + SetWindowPos 兜底。
 */
const FOCUS_PS = `
$ErrorActionPreference='SilentlyContinue'
Add-Type -Namespace N -Name W -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
public delegate bool EnumProc(IntPtr h, IntPtr l);
[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f);
[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extra);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
public struct RECT { public int L,T,R,B; }
public struct POINT { public int X,Y; }
'@
$want = $env:BSK_WIN_TITLE
$script:found = [IntPtr]::Zero
$script:title = ''
$script:best = [IntPtr]::Zero
$script:bestArea = 0
$script:bestTitle = ''
$cb = [N.W+EnumProc]{ param($h,$l)
  if([N.W]::IsWindowVisible($h)){
    $pp = [uint32]0
    [void][N.W]::GetWindowThreadProcessId($h,[ref]$pp)
    $pn = (Get-Process -Id $pp -ErrorAction SilentlyContinue).ProcessName
    if($pn -eq 'msedge'){
      # 2026-12-20 实测：主 Edge 窗口最小化时，bsk 新开的窗口即使拉到前台，
      # Chromium 仍判页面 hidden（评论区不加载）。先把所有最小化的 Edge 窗口恢复。
      if([N.W]::IsIconic($h)){ [void][N.W]::ShowWindow($h,9); Start-Sleep -Milliseconds 250 }
      $sb = New-Object System.Text.StringBuilder 512
      [void][N.W]::GetWindowText($h,$sb,512)
      $t = $sb.ToString()
      $r0 = New-Object N.W+RECT
      [void][N.W]::GetWindowRect($h,[ref]$r0)
      $a = [int](($r0.R-$r0.L) * ($r0.B-$r0.T))
      if($want -and $t.Contains($want) -and $script:found -eq [IntPtr]::Zero){ $script:found = $h; $script:title = $t }
      if($a -gt $script:bestArea){ $script:best = $h; $script:bestArea = $a; $script:bestTitle = $t }
    }
  }
  return $true
}
[void][N.W]::EnumWindows($cb,[IntPtr]::Zero)
# 标题对不上（Agent Window 标题还是上一页的）就退回"面积最大的 Edge 窗口"
if($script:found -ne [IntPtr]::Zero){ $h = $script:found; $t = $script:title }
elseif($script:best -ne [IntPtr]::Zero){ $h = $script:best; $t = $script:bestTitle }
else { "NOTFOUND"; exit 1 }
[N.W]::keybd_event(0x12,0,0,[IntPtr]::Zero)
[N.W]::keybd_event(0x12,0,2,[IntPtr]::Zero)
[void][N.W]::ShowWindow($h,9)
$fg = [N.W]::GetForegroundWindow()
$pp2 = [uint32]0
$tf = [N.W]::GetWindowThreadProcessId($fg,[ref]$pp2)
$tc = [N.W]::GetCurrentThreadId()
[void][N.W]::AttachThreadInput($tc,$tf,$true)
[void][N.W]::SetWindowPos($h,[IntPtr](-1),0,0,0,0,(0x0001 -bor 0x0002))
[void][N.W]::SetWindowPos($h,[IntPtr](-2),0,0,0,0,(0x0001 -bor 0x0002))
[void][N.W]::BringWindowToTop($h)
[void][N.W]::SetForegroundWindow($h)
[void][N.W]::AttachThreadInput($tc,$tf,$false)
# 模拟一次真实鼠标点击（标题栏）：只有真实输入事件才会让 Chromium 重新计算可见性，
# 2026-12-16 实测：仅 SetForegroundWindow 后页面仍是 hidden，人工点一下才变 visible。
$r = New-Object N.W+RECT
[void][N.W]::GetWindowRect($h,[ref]$r)
$old = New-Object N.W+POINT
[void][N.W]::GetCursorPos([ref]$old)
[void][N.W]::SetCursorPos([int](($r.L+$r.R)/2), [int]($r.T+14))
Start-Sleep -Milliseconds 180
[N.W]::mouse_event(0x0002,0,0,0,[IntPtr]::Zero)
Start-Sleep -Milliseconds 80
[N.W]::mouse_event(0x0004,0,0,0,[IntPtr]::Zero)
Start-Sleep -Milliseconds 400
[void][N.W]::SetCursorPos($old.X,$old.Y)
Start-Sleep -Milliseconds 500
$fg2 = [N.W]::GetForegroundWindow()
"hwnd=$h title='" + $t + "' iconic=" + [N.W]::IsIconic($h) + " isForeground=" + ($fg2 -eq $h)
`

function focusEdgeWindow(titleSub) {
  try {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', FOCUS_PS], {
      encoding: 'utf8', timeout: 20_000, windowsHide: true,
      env: { ...process.env, BSK_WIN_TITLE: String(titleSub || '') },
    })
    return String(r.stdout || r.stderr || '').trim().replace(/\s+/g, ' ').slice(0, 120) || '(no-output)'
  } catch (e) { return 'ERR ' + String(e).slice(0, 80) }
}

/**
 * 用浏览器发一条评论（全自动，真实鼠标事件）。
 * @returns {Promise<{code:number,out:string,rpid:string}>}
 */
export async function sendCommentViaBrowser({ bskPath, scope, bvid, aid, message, botMid, dryRun = false, watch = {}, onEvent = null, url: urlOverride = '', replyType = 1, root = '', parent = '', targetAuthor = '', targetContent = '' }) {
  const lines = []
  const log = (s) => { lines.push(s) }
  // bsk 的人工协作：有人在同一个标签页上操作时，Agent 的输入会被挂起（页面浮条显示「现在由你操作」）
  const holdHint = (r) => {
    const s = String((r && r.stderr) || '') + String((r && r.stdout) || '')
    return /human|cooperat|borrow|hold|人工|协作|接手/i.test(s) ? ' · 人工正在操作该页（别动那个窗口，Agent 才能继续）' : ''
  }
  // 过程事件（可选）：用来把「打开→观看→激活评论框→发布→取 rpid→核验」写进日记，便于事后看效果
  const emit = (stage, note, extra = {}) => { try { if (onEvent) onEvent({ stage, note, ...extra }) } catch {} }
  // 完整播放配置（默认 1.25x 静音、95%/ended 算看完、软上限 20min）；传 watch.enabled=false 跳过
  const wOpt = { enabled: true, rate: 1.25, maxMs: 20 * 60 * 1000, targetRatio: 0.95, ...watch }

  const edgeId = findEdgeBrowser(bskPath)
  if (!edgeId) {
    let why = ''
    try {
      const r = runBsk(bskPath, ['status', '--json'], { timeoutMs: 15_000 })
      why = String(r.stderr || r.stdout || r.error || '').replace(/\s+/g, ' ').slice(0, 160)
    } catch {}
    log(`browser-offline: 无已连接的 Edge 浏览器${why ? `（bsk status: ${why}）` : ''}`)
    return { code: 12, out: lines.join('\n'), rpid: '' }
  }
  // 独立 scope，避免复用控制上下文已过期的旧会话
  const sc = `${scope || 'doubao-bot'}-${Date.now().toString(36).slice(-4)}`

  const url = urlOverride || `https://www.bilibili.com/video/${bvid}`
  const open = runBsk(bskPath, ['open', '--scope', sc, '--browser', edgeId, '--focus', '--json', url, '--wait-until', 'networkidle', '--timeout-ms', '30000', '--max-tokens', '3000'], { timeoutMs: 45_000 })
  if (open.code !== 0 && !parseJsonish(open.stdout)) {
    const hint = (open.stderr || open.stdout || '').slice(0, 120)
    if (/collaboration|confirm|borrow|cooperate/i.test(hint)) log(`browser-blocked: 需人工协作（${hint.replace(/\n/g, ' ')}）`)
    else log(`browser-open-fail(code=${open.code}): ${hint.replace(/\n/g, ' ')}`)
    return { code: 12, out: lines.join('\n'), rpid: '' }
  }
  log(`browser-open: ${url} (edge=${edgeId}, scope=${sc})`)
  // 开页就立刻静音（不等 watch 阶段），避免视频页自动播放时先出声
  muteAllVideos(bskPath, sc)

  try {
  // 页面必须是 visible，评论区才会懒加载；被遮挡/不在前台时 Chromium 会判 hidden
  const readVis = () => String(evalU(bskPath, sc, 'document.visibilityState').stdout || '').trim() || 'unknown'
  const pageTitle = () => String(evalValue(bskPath, sc, 'JSON.stringify(document.title)') || '')
  let vis = readVis()
  if (vis !== 'visible') {
    log(`browser-visibility: ${vis} → 尝试激活 Edge 窗口`)
    const fr = focusEdgeWindow(pageTitle().slice(0, 40))
    log(`browser-focus: ${fr}`)
    // 激活后 Chromium 重算可见性有延迟（实测 1~3s），轮询 8 秒；窗口都没找到（NOTFOUND，
    // 服务以 SYSTEM 跑在 session 0 看不到用户桌面窗口）就别白等，1 秒复读一次即可
    const waitAfterFocus = /NOTFOUND/i.test(fr) ? 1 : 8
    for (let i = 0; i < waitAfterFocus && vis !== 'visible'; i++) { await sleep(1000); vis = readVis() }
    log(`browser-visibility-after-focus: ${vis}`)
    // 仍不可见：把本会话的标签页真正切到前台（bsk open 常把新标签开成后台页 → 页面 hidden）
    if (vis !== 'visible') {
      const sync0 = parseJsonish(runBsk(bskPath, ['sync', '--scope', sc, '--json'], { timeoutMs: 20_000 }).stdout)
      const tabId = sync0?.observation?.tab_id
      const sid = sync0?.session_id
      if (tabId) {
        const sel = runBsk(bskPath, ['tab', 'select', String(tabId), ...(sid ? ['--session', String(sid)] : [])], { timeoutMs: 15_000 })
        log(`browser-tab-select: ${(sel.stdout || sel.stderr || '').slice(0, 80).replace(/\s+/g, ' ')}`)
        // tab select 会重置控制上下文，必须重新 sync 再 evaluate
        parseJsonish(runBsk(bskPath, ['sync', '--scope', sc, '--json'], { timeoutMs: 20_000 }).stdout)
        for (let i = 0; i < 6 && vis !== 'visible'; i++) { await sleep(1000); vis = readVis() }
        log(`browser-visibility-after-tabselect: ${vis}`)
      }
    }
    // 兜底再激活一次（窗口被别的窗口完全盖住时，第一次点击可能被前台锁吃掉）
    if (vis !== 'visible') {
      const fr2 = focusEdgeWindow(pageTitle().slice(0, 40))
      log(`browser-focus-retry: ${fr2}`)
      const waitRetry = /NOTFOUND/i.test(fr2) ? 1 : 6
      for (let i = 0; i < waitRetry && vis !== 'visible'; i++) { await sleep(1000); vis = readVis() }
      log(`browser-visibility-after-retry: ${vis}`)
    }
  }
  emit('visibility', vis)
  // 2026-12-31 优化：页面 hidden 时评论区/播放器都不会正常加载，硬看 60 秒 + 反复重试评论框
  // 只会白耗 2 分钟还占掉一轮节奏 → 直接跳过不硬试，上层撤销占位并 3 分钟后重试。
  if (vis === 'hidden') {
    log('browser-hidden-skip: 页面处于 hidden（Edge 不在前台/被遮挡或锁屏），不硬试，本次未发布')
    return { code: 12, out: lines.join('\n'), rpid: '' }
  }
  if (vis !== 'visible') log(`browser-visibility-warn: 页面可见性未确认（${vis}），继续尝试`)

  // 完整播放完再评论（1.25x 静音真播；95%/ended 算看完；软上限 20min 防超长死等）
  if (wOpt.enabled) {
    const w = await watchVideoFull(bskPath, sc, wOpt)
    if (w.ok) log(`browser-watch: 播放完成 ${w.watchedSec}/${w.duration}s${w.ended ? ' (ended)' : w.timedOut ? ' (软上限停止)' : ''}`)
    else log(`browser-watch: 播放未完成（${w.error}），继续评论`)
    // 观看途中页面变 hidden：播放器/评论区都会被挂起，不硬试，直接跳过
    if (!w.ok && w.error === 'page-hidden') {
      emit('watch', `观看 ${w.watchedSec || 0}/${w.duration || 0}s`, { watchedSec: w.watchedSec || 0, duration: w.duration || 0, ended: false, timedOut: false })
      log('browser-hidden-skip: 观看途中页面变 hidden，不硬试，本次未发布')
      return { code: 12, out: lines.join('\n'), rpid: '' }
    }
    emit('watch', `观看 ${w.watchedSec || 0}/${w.duration || 0}s`, {
      watchedSec: w.watchedSec || 0, duration: w.duration || 0, ended: !!w.ended, timedOut: !!w.timedOut,
    })
  } else {
    await sleep(3500 + Math.floor(Math.random() * 2000))
  }
  // 滚到评论区
  evalU(bskPath, sc, `(()=>{const h=document.querySelector('bili-comments');if(h)h.scrollIntoView({block:'center'});else window.scrollTo(0,Math.floor(window.innerHeight*0.75));return true})()`)
  await sleep(2000)

  // 子回复模式（root+parent）：先点目标评论的「回复」→ 回复框出现后再填文案
  const isChildReply = !!(root && parent)
  if (isChildReply) {
    let replyBtn = null
    let hiddenHits2 = 0
    for (let i = 0; i < 8; i++) {
      replyBtn = findCommentReplyButtonRef(snapshotText(bskPath, sc), { author: targetAuthor, content: targetContent })
      if (replyBtn) break
      const v2 = readVis()
      if (v2 === 'hidden') {
        hiddenHits2++
        if (hiddenHits2 >= 2) {
          log('browser-hidden-skip: 寻找目标评论时页面 hidden，不硬试，本次未发布')
          return { code: 12, out: lines.join('\n'), rpid: '' }
        }
        log('browser-visibility-drop: hidden → 尝试激活窗口')
        const fr = focusEdgeWindow(pageTitle().slice(0, 40))
        log(`browser-focus2: ${fr}`)
        if (!/NOTFOUND/i.test(fr)) await sleep(2000)
      } else if (v2 !== 'visible') {
        log(`browser-visibility-drop: ${v2} → 继续等待评论区`)
      }
      evalU(bskPath, sc, `(()=>{const h=document.querySelector('bili-comments');if(h)h.scrollIntoView({block:'center'});return true})()`)
      await sleep(2000)
    }
    if (!replyBtn) {
      log(`browser-reply-target-not-found: 没找到 ${targetAuthor || '目标'} 的评论（root=${root}，vis=${readVis()}）`)
      return { code: 12, out: lines.join('\n'), rpid: '' }
    }
    log(`browser-reply-target: ${targetAuthor || ''} 回复按钮 ${replyBtn}`)
    const rc = clickRef(bskPath, sc, replyBtn)
    if (rc.code !== 0) {
      log(`browser-click-reply-btn-fail(code=${rc.code}): ${(rc.stderr || rc.stdout).slice(0, 120).replace(/\n/g, ' ')}${holdHint(rc)}`)
      return { code: 12, out: lines.join('\n'), rpid: '' }
    }
    await sleep(1500)
    let replyBox = null
    for (let i = 0; i < 6; i++) {
      replyBox = findReplyTextboxRef(snapshotText(bskPath, sc))
      if (replyBox) break
      await sleep(1200)
    }
    if (!replyBox) {
      log(`browser-reply-box-not-found: 点击回复后没出现回复框（vis=${readVis()}）`)
      return { code: 12, out: lines.join('\n'), rpid: '' }
    }
    log(`browser-reply-box: ${replyBox}`)
    emit('box', `回复框 ${replyBox}`)
    const ck = clickRef(bskPath, sc, replyBox)
    if (ck.code !== 0) {
      log(`browser-click-textbox-fail(code=${ck.code}): ${(ck.stderr || ck.stdout).slice(0, 120).replace(/\n/g, ' ')}${holdHint(ck)}`)
      return { code: 12, out: lines.join('\n'), rpid: '' }
    }
    emit('activate', '回复框已激活')
    await sleep(1500)
    const fillTarget2 = findReplyTextboxRef(snapshotText(bskPath, sc)) || replyBox
    const fl2 = fillRef(bskPath, sc, fillTarget2, message)
    if (fl2.code !== 0) {
      log(`browser-fill-fail(code=${fl2.code}): ${(fl2.stderr || fl2.stdout).slice(0, 120).replace(/\n/g, ' ')}${holdHint(fl2)}`)
      return { code: 12, out: lines.join('\n'), rpid: '' }
    }
    log('browser-fill: ok')
    emit('fill', '文案已填入')
    await sleep(1200)
  } else {
  // 定位评论输入框（可见窗口下评论区自然加载）
  let textboxRef = null
  let hiddenHits = 0
  for (let i = 0; i < 8; i++) {
    textboxRef = findCommentTextboxRef(snapshotText(bskPath, sc))
    if (textboxRef) break
    // 页面中途又变 hidden（窗口被遮挡/最小化）→ 评论区不会加载；最多试 2 次就放弃，不硬耗
    const v2 = readVis()
    if (v2 === 'hidden') {
      hiddenHits++
      if (hiddenHits >= 2) {
        log('browser-hidden-skip: 等待评论框时页面 hidden，不硬试，本次未发布')
        return { code: 12, out: lines.join('\n'), rpid: '' }
      }
      log('browser-visibility-drop: hidden → 尝试激活窗口')
      const fr = focusEdgeWindow(pageTitle().slice(0, 40))
      log(`browser-focus2: ${fr}`)
      if (!/NOTFOUND/i.test(fr)) await sleep(2000)
    } else if (v2 !== 'visible') {
      log(`browser-visibility-drop: ${v2} → 继续等待评论区`)
    }
    evalU(bskPath, sc, `(()=>{const h=document.querySelector('bili-comments');if(h)h.scrollIntoView({block:'center'});return true})()`)
    await sleep(2000)
  }
  if (!textboxRef) {
    log(`browser-comment-box-not-found: 评论输入框未加载（vis=${readVis()}）`)
    return { code: 12, out: lines.join('\n'), rpid: '' }
  }
  log(`browser-textbox: ${textboxRef}`)
  emit('box', `评论框 ${textboxRef}`)

  // 真实鼠标点评论框 → 激活编辑态（关键：bsk click 即可，无需人工）
  const ck = clickRef(bskPath, sc, textboxRef)
  if (ck.code !== 0) {
    log(`browser-click-textbox-fail(code=${ck.code}): ${(ck.stderr || ck.stdout).slice(0, 120).replace(/\n/g, ' ')}${holdHint(ck)}`)
    return { code: 12, out: lines.join('\n'), rpid: '' }
  }
  emit('activate', '评论框已激活')
  await sleep(2000)

  // 填入文案（编辑态激活后重新定位）
  const fillTarget = findCommentTextboxRef(snapshotText(bskPath, sc)) || textboxRef
  const fl = fillRef(bskPath, sc, fillTarget, message)
  if (fl.code !== 0) {
    log(`browser-fill-fail(code=${fl.code}): ${(fl.stderr || fl.stdout).slice(0, 120).replace(/\n/g, ' ')}${holdHint(fl)}`)
    return { code: 12, out: lines.join('\n'), rpid: '' }
  }
  log('browser-fill: ok')
  emit('fill', '文案已填入')
  await sleep(1200)
  }

  // 找发布按钮（编辑态激活后应出现）并真实点击，只点一次
  let pubRef = null
  for (let i = 0; i < 4; i++) {
    pubRef = findPublishButtonRef(snapshotText(bskPath, sc))
    if (pubRef) break
    await sleep(1500)
  }
  if (!pubRef) {
    log('browser-publish-button-not-found: 编辑态未激活')
    return { code: 12, out: lines.join('\n'), rpid: '' }
  }
  if (dryRun) {
    log(`browser-dry-run: 发布按钮已定位 ${pubRef}，编辑态激活正常，未执行发布`)
    const out = [`code=0`, `rpid=`, `transport=browser`, `dry-run=ok`, ...lines]
    return { code: 0, out: out.join('\n'), rpid: '' }
  }
  // 发布前最后确认一次：页面 hidden 时不点发布（避免 hidden 状态下的评论被风控吞掉）
  if (readVis() === 'hidden') {
    log('browser-hidden-skip: 发布前页面变 hidden，放弃发布，本次未发布')
    return { code: 12, out: lines.join('\n'), rpid: '' }
  }
  // 发布前先发 intent：即使进程之后被超时杀掉，日记里也留下"这条评论点过发布"的痕迹
  emit('intent', message)
  const cp = clickRef(bskPath, sc, pubRef)
  if (cp.code !== 0) {
    log(`browser-click-publish-fail(code=${cp.code}): ${(cp.stderr || cp.stdout).slice(0, 120).replace(/\n/g, ' ')}${holdHint(cp)}`)
    return { code: 12, out: lines.join('\n'), rpid: '' }
  }
  log(`browser-published: clicked ${pubRef} at ${new Date().toISOString()}`)
  emit('publish', `已点击发布 ${pubRef}`)

  // 读 rpid（新鲜会话 --unverified；失败不致命，匿名核验可用 mid+文本匹配）
  let rpid = ''
  for (let i = 0; i < 4; i++) {
    await sleep(2500)
    rpid = readNewRpid(bskPath, sc, botMid, message)
    if (rpid) break
  }
  log(`browser-rpid: ${rpid || '(未取到)'}`)
  emit('rpid', rpid || '(未取到)')

  // 匿名核验，定 exit code
  // 2026-12-18 实测：刚点发布时匿名公开列表有缓存/审核延迟，10 秒内查不到不代表被吞
  // （rpid 323492597201 当时判 shadow，稍后匿名 mode=2 最新列表可见）。这里轮询等待再下结论；
  // 仍未出现则交给上层 follow-await 的延迟复核（见 runPendingCommentRechecks）。
  let status = 'unknown'
  let verifyAttempt = 0
  const verifyWaits = [4000, 6000, 8000, 10000, 12000, 15000]
  const verifyBudgetMs = Math.max(0, Number(process.env.BSK_VERIFY_WAIT_MS ?? 60_000))
  const verifyStart = Date.now()
  for (;;) {
    verifyAttempt++
    status = isChildReply
      ? await checkPublicChild(aid, root, rpid, botMid, message)
      : await checkPublic(aid, rpid, botMid, message, replyType)
    const elapsed = Date.now() - verifyStart
    log(`[state-check] attempt=${verifyAttempt} anonymous=${status} elapsed=${Math.round(elapsed / 1000)}s`)
    if (status === 'visible') break
    const wait = verifyWaits[Math.min(verifyAttempt - 1, verifyWaits.length - 1)]
    if (elapsed + wait > verifyBudgetMs) break
    await sleep(wait)
  }
  log(`[state-check] anonymous=${status}`)
  emit('verify', status)
  let code
  if (status === 'visible') code = 0
  else if (status === 'shadow') code = 7
  else code = 9

  const outParts = [`code=${code}`, `rpid=${rpid || ''}`, ...(isChildReply ? [`root=${root}`] : []), `transport=browser`, `[state-check] state=${status}`, ...lines]
  return { code, out: outParts.join('\n'), rpid }
  } finally {
    // 发完评论（无论成功/失败/干跑）都停播并关闭视频窗口，避免视频留在后台继续播
    stopAndCloseVideo(bskPath, sc)
  }
}
