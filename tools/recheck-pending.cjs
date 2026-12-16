// 20分钟后复查 rpid 是否从"审核中"转为公开
const BVID = 'BV1zukCz5EBX'
const RPID = '325984703808'
const MID = '1184594322'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36'
const H = { 'user-agent': UA, referer: 'https://www.bilibili.com/' }
const fs = require('fs')
const LOG = 'C:/Users/Administrator/.doubao-bot/recheck-325984703808.txt'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  await sleep(20 * 60 * 1000)
  const stamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
  let out = `[${stamp}] 复查 rpid=${RPID}\n`
  try {
    const v = await (await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${BVID}`, { headers: H })).json()
    const aid = v.data.aid
    const d = await (await fetch(`https://api.bilibili.com/x/v2/reply/detail?oid=${aid}&type=1&root=${RPID}`, { headers: H })).json()
    const root = d && d.data && d.data.root
    out += `detail: code=${d.code} ${root ? `state=${root.state} like=${root.like} rpid=${root.rpid}` : 'root空'}\n`
    let hit = false, hitMid = false, seen = 0, next = 0
    for (let p = 0; p < 6; p++) {
      const j = await (await fetch(`https://api.bilibili.com/x/v2/reply/main?oid=${aid}&type=1&mode=2&next=${next}&ps=20`, { headers: H })).json()
      const reps = (j && j.data && j.data.replies) || []
      seen += reps.length
      for (const r of reps) { if (String(r.rpid) === RPID) hit = true; if (String(r.mid) === MID) hitMid = true }
      if (j && j.data && j.data.cursor && j.data.cursor.is_end) break
      next = j && j.data && j.data.cursor && j.data.cursor.next
      if (!next) break
      await sleep(600)
    }
    out += `匿名(最新)扫 ${seen} 条: 命中rpid=${hit} 出现本账号=${hitMid}\n`
    out += hit ? '判定: ✅ 审核通过，已公开（此前是审核延迟）\n' : '判定: ❌ 仍不在公开列表（真被遮/长期审核）\n'
  } catch (e) { out += 'ERR ' + e.message + '\n' }
  console.log(out)
  try { fs.appendFileSync(LOG, out) } catch {}
})()
