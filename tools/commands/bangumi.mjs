import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BILI = path.join(__dirname, '..', 'bili.mjs')

const SKIP_TOKENS = ['预告', '花絮', 'pv', '特典', '番外', 'sp', 'ova', '先行', '短片', '小剧场']

export async function fetchBiliJson(u) {
  const res = await fetch(u, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'referer': 'https://www.bilibili.com/',
    },
  })
  return res.json()
}

export function parseSeasonId(url) {
  if (!url) return null
  const ss = url.match(/ss(\d+)/)
  if (ss) return { type: 'ss', id: ss[1] }
  const ep = url.match(/ep(\d+)/)
  if (ep) return { type: 'ep', id: ep[1] }
  return null
}

// ⚠️ 预告的 title/index_title 常常是干净的（如 title="199"、index_title=""），
// 只有 show_title / badge 才带"预告"字样（如 show_title="慕兰之战第23集预告"、
// badge="预告"）。只看前两个字段会把预告当正片，评论就发到了预告页上（2026-11-07 踩过）。
export function isNon正片(ep) {
  const hay = (
    (ep.title || '') + ' ' +
    (ep.index_title || '') + ' ' +
    (ep.show_title || '') + ' ' +
    (ep.badge || '')
  ).toLowerCase()
  return SKIP_TOKENS.some(t => hay.includes(t))
}

// 给定 BV，判断它是不是番剧里的预告/花絮（用于"直接给了视频链接"的任务）。
// 不是番剧视频（没有 redirect_url → /ep\d+）返回 null，交给调用方照常发。
export async function lookupEpisodeByBvid(bvid) {
  const view = await fetchBiliJson(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`)
  const redirect = String(view?.data?.redirect_url || '')
  const epId = (redirect.match(/\/ep(\d+)/) || [])[1]
  if (!epId) return null

  const info = await fetchBiliJson(`https://api.bilibili.com/pgc/view/web/season?ep_id=${epId}`)
  if (info?.code !== 0) return null
  const result = info?.result || {}
  const all = [
    ...(result.episodes || []),
    ...(result.section || []).flatMap(s => s?.episodes || []),
  ]
  const ep = all.find(e => String(e.id) === String(epId))
  return ep ? { ...ep, ep_id: epId, season_title: result.title || '' } : null
}

export async function resolveBangumi(rawUrl) {
  const parsed = parseSeasonId(rawUrl)
  if (!parsed) return { ok: false, error: '链接里找不到 ss 或 ep 号' }

  let seasonId = ''
  if (parsed.type === 'ss') {
    seasonId = parsed.id
  } else {
    const j = await fetchBiliJson(`https://api.bilibili.com/pgc/view/web/season?ep_id=${parsed.id}`)
    seasonId = String(j?.result?.season_id || '')
    if (!seasonId) return { ok: false, error: '无法从 ep 链接反查 season_id' }
  }

  const info = await fetchBiliJson(`https://api.bilibili.com/pgc/view/web/season?season_id=${seasonId}`)
  if (info.code !== 0) return { ok: false, error: info.message || `API code=${info.code}` }

  const result = info.result || {}
  const allEps = result.episodes || []

  const 正片 = allEps
    .filter(e => (e.pub_time || 0) > 0)
    .filter(e => !isNon正片(e))
    .sort((a, b) => (b.pub_time || 0) - (a.pub_time || 0))

  const latest = 正片[0]
  if (!latest) {
    const previewCount = allEps.filter(e => (e.pub_time || 0) > 0 && isNon正片(e)).length
    if (previewCount > 0) {
      return { ok: false, reason: 'preview-only', error: `目前只有预告/花絮（${previewCount} 条），没有已上线的正片 → 不评论` }
    }
    return { ok: false, reason: 'no-episode', error: '这个番剧里找不到已上线的正片（可能还没开播）' }
  }

  const videoUrl = latest.bvid
    ? `https://www.bilibili.com/video/${latest.bvid}`
    : `https://www.bilibili.com/bangumi/play/ep${latest.id}`

  const pubDate = latest.pub_time
    ? new Date(latest.pub_time * 1000).toLocaleString('zh-CN')
    : ''

  return {
    ok: true,
    title: result.title || '',
    season_id: seasonId,
    total_eps: 正片.length,
    latest: {
      ep_id: latest.id,
      bvid: latest.bvid || '',
      aid: latest.aid || '',
      index: latest.index || '',
      title: latest.title || latest.long_title || '',
      index_title: latest.index_title || '',
      pub_time: latest.pub_time || 0,
      pub_date: pubDate,
      url: `https://www.bilibili.com/bangumi/play/ep${latest.id}`,
      video_url: videoUrl,
    },
  }
}

async function cliMain() {
  const raw = process.argv.slice(2)
  const args = {}
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i]
    if (a.startsWith('--')) args[a.slice(2)] = raw[++i] ?? true
  }
  const url = args.url || args.u || ''
  if (!url) { console.log(JSON.stringify({ error: '需要 --url <番剧链接>' })); process.exit(1) }

  const r = await resolveBangumi(url)
  if (!r.ok) { console.log(JSON.stringify({ error: r.error })); process.exit(1) }
  console.log(JSON.stringify(r, null, 2))
}

const isDirectRun = process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])
if (isDirectRun) {
  cliMain().catch(e => console.log(JSON.stringify({ error: String(e?.message || e) })))
}