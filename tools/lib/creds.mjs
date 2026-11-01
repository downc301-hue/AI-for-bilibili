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