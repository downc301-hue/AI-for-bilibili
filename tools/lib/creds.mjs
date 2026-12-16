import fs from 'node:fs'
import path from 'node:path'

// 凭据统一入口：优先 ~/.doubao-bot（Web UI 保存的最新 Cookie），
// 回退 ~/.bili-ai（老目录，2026-10-18 之后可能已过期）。
export function loadCreds(opts = {}) {
  const _home = process.env.USERPROFILE || process.env.HOME || '/'
  const accountId = typeof opts === 'string' ? opts : (opts.accountId || '')

  const aFile = path.join(_home, '.doubao-bot', 'accounts.json')
  try {
    if (fs.existsSync(aFile)) {
      const j = JSON.parse(fs.readFileSync(aFile, 'utf8'))
      const aid = accountId || j.activeId || j.defaultId
      if (aid) {
        const list = Array.isArray(j.accounts) ? j.accounts : []
        const acc = list.find(a => String(a.id) === String(aid))
        if (acc && acc.sessdata) {
          const c = {
            sessdata: acc.sessdata,
            bili_jct: acc.bili_jct || acc.biliJct || '',
            buvid3: acc.buvid3 || '',
            buvid4: acc.buvid4 || '',
            buvid_fp: acc.buvid_fp || '',
            b_lsid: acc.b_lsid || '',
            biliJct: acc.bili_jct || acc.biliJct || '',
            // 设备指纹对齐浏览器：DedeUserID / _uuid 浏览器必带，缺失是非浏览器特征
            dede_user_id: acc.dede_user_id || acc.DedeUserID || '',
            mid: acc.mid || '',
            _uuid: acc._uuid || acc.uuid || '',
            // 可选：账号级自定义 UA / Client Hints，与浏览器一致时更像真人
            userAgent: acc.userAgent || '',
            secChUa: acc.secChUa || '',
            secChUaMobile: acc.secChUaMobile || '',
            secChUaPlatform: acc.secChUaPlatform || '',
          }
          if (c.sessdata) return c
        }
      }
    }
  } catch {}

  for (const dir of ['.doubao-bot', '.bili-ai']) {
    const p = path.join(_home, dir, 'credentials.json')
    try {
      const c = JSON.parse(fs.readFileSync(p, 'utf8'))
      if (c && c.sessdata) {
        c.bili_jct = c.bili_jct || c.biliJct || ''
        return c
      }
    } catch {}
  }
  throw new Error('credentials.json / accounts.json 在 .doubao-bot 和 .bili-ai 都不存在或无效')
}

// ── 浏览器指纹对齐助手（所有发 B站 请求的地方都应走这里，避免各自拼 Cookie 再漂移）──
export const DEFAULT_BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export function biliUserAgent(creds) {
  return (creds && creds.userAgent && String(creds.userAgent).trim()) || DEFAULT_BILI_UA
}

// 拼出与真实浏览器一致的 Cookie 头：SESSDATA + bili_jct + buvid3 三件套，
// 再补 DedeUserID / buvid4 / buvid_fp / b_lsid / _uuid 这些设备指纹字段。
// 缺省字段自动跳过（不发空值），缺省账号（未导入浏览器指纹）也能正常跑。
export function buildBiliCookie(creds) {
  if (!creds) return ''
  const parts = [
    `SESSDATA=${creds.sessdata}`,
    `bili_jct=${creds.bili_jct || creds.biliJct || ''}`,
    `buvid3=${creds.buvid3 || ''}`,
  ]
  const duid = creds.dede_user_id || creds.mid
  if (duid) parts.push(`DedeUserID=${duid}`)
  if (creds.buvid4) parts.push(`buvid4=${creds.buvid4}`)
  if (creds.buvid_fp) parts.push(`buvid_fp=${creds.buvid_fp}`)
  if (creds.b_lsid) parts.push(`b_lsid=${creds.b_lsid}`)
  if (creds._uuid) parts.push(`_uuid=${creds._uuid}`)
  return parts.join('; ')
}

// Client Hints 头：账号配了就用账号的（与浏览器一致），否则回退默认 Chrome 131。
export function biliSecChUa(creds) {
  return {
    'sec-ch-ua': (creds && creds.secChUa && String(creds.secChUa).trim()) || '"Not_A Brand";v="8", "Chromium";v="131", "Google Chrome";v="131"',
    'sec-ch-ua-mobile': (creds && creds.secChUaMobile && String(creds.secChUaMobile).trim()) || '?0',
    'sec-ch-ua-platform': (creds && creds.secChUaPlatform && String(creds.secChUaPlatform).trim()) || '"Windows"',
  }
}