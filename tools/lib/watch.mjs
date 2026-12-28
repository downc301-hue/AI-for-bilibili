// watch.mjs —— 「像真人一样看视频」的最小实现
//
// 背景（2026-12-04）：
//   脚本评论在热门新集被判定为影子评论，而同样指纹的浏览器手动评论正常。
//   差异不在设备指纹，而在缺少「播放行为」：浏览器会先打开视频页、拉 playurl、
//   持续发 heartbeat，再评论。这里补齐这段真实播放序列。
//
// 职责：
//   - watchVideo: 打开视频页 → wbi playurl → 30~90s heartbeat → 结束心跳
//   - browseAway: 首页 + 热门列表随便看一两个短视频（等更新时保持真人节奏）
//
// 所有失败都只记录、不抛异常：观看预热失败不能阻断发评论。
import crypto from 'node:crypto'
import { loadCreds, buildBiliCookie, biliUserAgent, biliSecChUa } from './creds.mjs'

const WBI_MIXIN_TAB = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52]
const _wbiKeyOf = (u) => u.slice(u.lastIndexOf('/') + 1, u.lastIndexOf('.'))
let _wbiCache = { at: 0, mixin: '' }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1))

function biliHeaders(creds, cookie, referer) {
  return {
    'user-agent': biliUserAgent(creds),
    referer,
    cookie,
    ...biliSecChUa(creds),
  }
}

// nav 里的 wbi_img → mixin key（10 分钟缓存）
async function getWbiMixin(creds, cookie) {
  if (_wbiCache.mixin && Date.now() - _wbiCache.at < 10 * 60 * 1000) return _wbiCache.mixin
  try {
    const nav = await (await fetch('https://api.bilibili.com/x/web-interface/nav', {
      headers: biliHeaders(creds, cookie, 'https://www.bilibili.com/'),
    })).json()
    const img = nav?.data?.wbi_img?.img_url
    const sub = nav?.data?.wbi_img?.sub_url
    if (!img || !sub) return ''
    const raw = _wbiKeyOf(img) + _wbiKeyOf(sub)
    _wbiCache = { at: Date.now(), mixin: WBI_MIXIN_TAB.map((i) => raw[i]).join('').slice(0, 32) }
    return _wbiCache.mixin
  } catch { return '' }
}

function wbiQuery(params, mixin) {
  const wts = Math.round(Date.now() / 1000)
  const clean = (v) => String(v).replace(/[!'()*]/g, '')
  const all = { ...params, wts }
  const query = Object.keys(all).sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(clean(all[k]))}`)
    .join('&')
  const w_rid = crypto.createHash('md5').update(query + mixin).digest('hex')
  return { query, w_rid, wts }
}

// 播放心跳：浏览器播放器每 15s 上报一次；这里按真实耗时发，结束再补一次
async function sendHeartbeat({ creds, cookie, aid, cid, bvid, playedSec, startTs, session }) {
  const body = new URLSearchParams({
    aid: String(aid),
    cid: String(cid),
    played_time: String(playedSec),
    realtime: String(playedSec),
    start_ts: String(startTs),
    type: '3',
    dt: '2',
    play_type: '0',
    csrf: creds.bili_jct || creds.biliJct || '',
    session,
  })
  const mid = creds.dede_user_id || creds.mid
  if (mid) body.set('mid', String(mid))
  try {
    const r = await fetch('https://api.bilibili.com/x/click-interface/web/heartbeat', {
      method: 'POST',
      headers: {
        ...biliHeaders(creds, cookie, `https://www.bilibili.com/video/${bvid}/`),
        origin: 'https://www.bilibili.com',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    })
    const j = await r.json().catch(() => null)
    return j?.code ?? null
  } catch { return null }
}

/**
 * 真实观看一段视频（失败不抛异常）
 * @param {{bvid?:string, aid?:string|number, cid?:string|number, minSec?:number, maxSec?:number, label?:string}} opt
 * @returns {Promise<{ok:boolean, watchedSec:number, cid:string, playCode:number|null, beatCode:number|null, error?:string}>}
 */
export async function watchVideo({ bvid, aid, cid, minSec = 30, maxSec = 90, label = '目标视频' } = {}) {
  const empty = (error) => ({ ok: false, watchedSec: 0, cid: String(cid || ''), playCode: null, beatCode: null, error })
  let creds
  try { creds = loadCreds() } catch { return empty('no-creds') }
  const m = /(BV[\w]+)/.exec(String(bvid || ''))
  const bv = m ? m[1] : ''
  if (!bv) return empty('no-bvid')

  const cookie = buildBiliCookie(creds)
  const pageUrl = `https://www.bilibili.com/video/${bv}/`

  // 1) 打开视频页（浏览器必然发生）
  try { await fetch(pageUrl, { headers: biliHeaders(creds, cookie, 'https://www.bilibili.com/') }) } catch {}

  // 2) 取 cid / 时长
  let vd = null
  try {
    const view = await (await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bv}`, {
      headers: biliHeaders(creds, cookie, pageUrl),
    })).json()
    if (view?.code === 0) vd = view.data
  } catch {}
  const videoCid = String(cid || vd?.cid || '')
  const duration = Number(vd?.duration || 0)
  const aidNum = String(aid || vd?.aid || '')
  if (!videoCid) return { ...empty('no-cid'), playCode: null }

  // 3) playurl（wbi 优先，失败回退普通接口）
  let playCode = null
  const playParams = { bvid: bv, cid: videoCid, qn: '80', fnval: '1', fourk: '1', platform: 'pc', high_quality: '1' }
  try {
    const mixin = await getWbiMixin(creds, cookie)
    if (mixin) {
      const { query, w_rid } = wbiQuery(playParams, mixin)
      const pj = await (await fetch(`https://api.bilibili.com/x/player/wbi/playurl?${query}&w_rid=${w_rid}`, {
        headers: biliHeaders(creds, cookie, pageUrl),
      })).json()
      playCode = pj?.code ?? null
    }
    if (playCode !== 0) {
      const pj2 = await (await fetch(`https://api.bilibili.com/x/player/playurl?${new URLSearchParams(playParams)}`, {
        headers: biliHeaders(creds, cookie, pageUrl),
      })).json()
      playCode = pj2?.code ?? playCode
    }
  } catch {}

  // 4) 计算本次观看时长（不超过视频本身时长，留 1s 余量）
  let lo = Math.max(3, Number(minSec) || 0)
  let hi = Math.max(lo, Number(maxSec) || lo)
  if (duration > 0) {
    const cap = Math.max(3, duration - 1)
    hi = Math.min(hi, cap)
    lo = Math.min(lo, hi)
  }
  const target = randInt(lo, hi)
  console.log(`   👀 ${label}：观看 ${target}s（cid=${videoCid}, playurl=${playCode ?? '?'}）`)

  // 5) 心跳：开始一次，之后每 15s 一次，结束时再补一次
  const startMs = Date.now()
  const startTs = Math.round(startMs / 1000)
  const session = crypto.randomBytes(16).toString('hex')
  let beatCode = null
  const beat = async () => {
    const elapsed = Math.max(0, Math.min(target, Math.round((Date.now() - startMs) / 1000)))
    const c = await sendHeartbeat({ creds, cookie, aid: aidNum, cid: videoCid, bvid: bv, playedSec: elapsed, startTs, session })
    if (beatCode === null) beatCode = c
    return c
  }
  await beat()
  while (true) {
    const left = target - Math.round((Date.now() - startMs) / 1000)
    if (left <= 0) break
    await sleep(Math.min(15, left) * 1000)
    await beat()
  }
  const watchedSec = Math.max(0, Math.round((Date.now() - startMs) / 1000))

  return { ok: true, watchedSec, cid: videoCid, playCode, beatCode }
}

/**
 * 搜索视频（WBI 签名），返回统一结构
 * @param {string} keyword
 * @param {number} page
 * @returns {Promise<Array<{bvid:string,aid:string,title:string,upMid:number,upName:string,play:number,pubTs:number,durationSec:number}>>}
 */
function parseDurationSec(s) {
  const parts = String(s || '').split(':').map(Number)
  if (!parts.length || parts.some(n => !Number.isFinite(n))) return 0
  return parts.reduce((acc, n) => acc * 60 + n, 0)
}

export async function searchVideos(keyword, page = 1, order = '') {
  const kw = String(keyword || '').trim()
  if (!kw) return []
  let creds
  try { creds = loadCreds() } catch { return [] }
  const cookie = buildBiliCookie(creds)
  try {
    const mixin = await getWbiMixin(creds, cookie)
    const params = { search_type: 'video', keyword: kw, page: String(page), page_size: '20' }
    if (order) params.order = order
    let url
    if (mixin) {
      const { query, w_rid } = wbiQuery(params, mixin)
      url = `https://api.bilibili.com/x/web-interface/wbi/search/type?${query}&w_rid=${w_rid}`
    } else {
      url = `https://api.bilibili.com/x/web-interface/search/type?${new URLSearchParams(params)}`
    }
    const j = await (await fetch(url, {
      headers: biliHeaders(creds, cookie, 'https://search.bilibili.com/'),
    })).json()
    const list = j?.data?.result || []
    if (j?.code !== 0) return []
    return list
      .filter(v => v?.bvid && v?.aid)
      .map(v => ({
        bvid: v.bvid,
        aid: String(v.aid),
        title: String(v.title || '').replace(/<[^>]+>/g, ''),
        upMid: Number(v.mid || 0),
        upName: v.author || '',
        play: Number(v.play || 0),
        pubTs: Number(v.pubdate || v.senddate || 0),
        durationSec: parseDurationSec(v.duration),
      }))
  } catch { return [] }
}

function shuffled(arr) {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

// 从候选视频里随机真看 1~maxVideos 个（受 budgetMs 约束）
async function watchRandomList(list, { budgetMs, minSec, maxSec, label, maxVideos = 2 }) {
  const t0 = Date.now()
  const pool = shuffled(list)
  let visited = 0
  for (const x of pool) {
    if (visited >= maxVideos) break
    const left = budgetMs - (Date.now() - t0)
    if (left < 15_000) break
    const cap = Math.max(5, Math.min(maxSec || 60, Math.floor(left / 1000) - 3))
    const lo = Math.min(minSec || 15, cap)
    const r = await watchVideo({ bvid: x.bvid, aid: x.aid, minSec: lo, maxSec: cap, label })
    if (r.ok) visited++
  }
  return visited
}

/**
 * 从收藏夹点开追剧：优先标题含 追剧/番剧/国创/凡人 的收藏夹
 * @param {{budgetMs?:number,minSec?:number,maxSec?:number,excludeBv?:string}} opt
 */
export async function browseFavorites({ budgetMs = 90_000, minSec = 20, maxSec = 60, excludeBv = '' } = {}) {
  let creds
  try { creds = loadCreds() } catch { return { visited: 0, error: 'no-creds' } }
  const mid = String(creds.dede_user_id || creds.mid || '')
  if (!mid) return { visited: 0, error: 'no-mid' }
  const cookie = buildBiliCookie(creds)
  let folders = []
  try {
    const j = await (await fetch(`https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${mid}`, {
      headers: biliHeaders(creds, cookie, `https://space.bilibili.com/${mid}/favlist`),
    })).json()
    folders = j?.data?.list || []
  } catch {}
  if (!folders.length) return { visited: 0, error: 'no-folder' }

  const prefer = folders.filter(f => /追剧|番剧|国创|凡人/.test(String(f.title || '')))
  const folder = (prefer.length ? prefer : folders)[Math.floor(Math.random() * (prefer.length || folders.length))]

  let medias = []
  try {
    const j = await (await fetch(`https://api.bilibili.com/x/v3/fav/resource/list?media_id=${folder.id}&pn=1&ps=20&order=mtime&type=0&platform=web`, {
      headers: biliHeaders(creds, cookie, `https://www.bilibili.com/medialist/detail/ml${folder.id}`),
    })).json()
    medias = j?.data?.medias || []
  } catch {}
  const pool = medias.filter(m => m?.bvid && m.bvid !== excludeBv)
  if (!pool.length) return { visited: 0, error: 'empty-folder', folder: folder.title }
  const visited = await watchRandomList(pool, { budgetMs, minSec, maxSec, label: `收藏·${folder.title || '追剧'}` })
  return { visited, folder: folder.title || '' }
}

/**
 * 日常刷「凡人修仙传二创」，让推荐流更偏向这类内容
 * @param {{keyword?:string,budgetMs?:number,minSec?:number,maxSec?:number}} opt
 */
export async function searchFanWorks({ keyword = '凡人修仙传 二创', budgetMs = 90_000, minSec = 20, maxSec = 60 } = {}) {
  const list = await searchVideos(keyword, 1)
  if (!list.length) return { visited: 0, error: 'empty-search' }
  const visited = await watchRandomList(list, { budgetMs, minSec, maxSec, label: '二创' })
  return { visited, keyword }
}

/**
 * 随便逛逛：打开首页 + 热门列表，挑 1~2 个短视频各看十几秒。
 * 用于等新集上线的时间窗，避免脚本干等（真人不会盯着刷新）。
 * @param {{budgetMs?:number, excludeBv?:string, maxVideos?:number}} opt
 */
export async function browseAway({ budgetMs = 60_000, excludeBv = '', maxVideos = 2 } = {}) {
  const t0 = Date.now()
  let creds
  try { creds = loadCreds() } catch { return { visited: 0 } }
  const cookie = buildBiliCookie(creds)

  let list = []
  try {
    await fetch('https://www.bilibili.com/', { headers: biliHeaders(creds, cookie, 'https://www.bilibili.com/') })
    const pj = await (await fetch('https://api.bilibili.com/x/web-interface/popular?ps=20&pn=1', {
      headers: biliHeaders(creds, cookie, 'https://www.bilibili.com/'),
    })).json()
    list = (pj?.data?.list || []).filter((x) => x?.bvid && x.bvid !== excludeBv)
  } catch {}

  if (!list.length) {
    await sleep(Math.min(budgetMs, 20_000))
    return { visited: 0 }
  }

  let visited = 0
  for (let i = 0; i < maxVideos; i++) {
    const left = budgetMs - (Date.now() - t0)
    if (left < 15_000) break
    const x = list[Math.floor(Math.random() * list.length)]
    const maxSec = Math.max(8, Math.min(35, Math.floor(left / 1000) - 5))
    const minSec = Math.min(12, maxSec)
    const r = await watchVideo({ bvid: x.bvid, minSec, maxSec, label: '随便看看' })
    if (r.ok) visited++
  }
  return { visited }
}
