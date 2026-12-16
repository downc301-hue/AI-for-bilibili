// materials.mjs —— 角色二创素材库（本地索引 + 文件管理 + 角色匹配）
//
// 背景（2026-12-04）：
//   主人有大量按角色分类的二创图片（主号常用它们获赞），希望小号评论
//   对应角色的二创视频时自动配该角色的图。这里负责素材的存储、导入、
//   检索与选图；上传图床与发评论由 at-reply / run-task-direct 完成。
//
// 数据（<PATHS.dataDir>）：
//   materials/            图片文件根目录（可含角色子目录）
//   materials.json        索引数组
//   materials-usage.json  使用记录 { [id]: { count, lastAt, lastBvid } }
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { PATHS } from '../../src/config.mjs'

const DATA_DIR = PATHS.dataDir
const MAT_DIR = path.join(DATA_DIR, 'materials')
const INDEX_FILE = path.join(DATA_DIR, 'materials.json')
const USAGE_FILE = path.join(DATA_DIR, 'materials-usage.json')
const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'])
const UNKNOWN_CHARACTER = '未分类'

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}
}
function readJson(p, fb) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return fb }
}
function writeJson(p, v) {
  ensureDir(path.dirname(p))
  fs.writeFileSync(p, JSON.stringify(v, null, 2))
}
function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex')
}
function isImageName(name) {
  return IMG_EXT.has(path.extname(String(name || '')).toLowerCase())
}
function sanitizeName(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '')
    .trim() || 'image'
}
function toPosix(p) {
  return String(p || '').split(path.sep).join('/')
}

export function materialsDir() { return MAT_DIR }

// ── 索引 ────────────────────────────────────────────────────────────────
export function loadIndex() {
  const arr = readJson(INDEX_FILE, [])
  if (!Array.isArray(arr)) return []
  return arr.filter(x => x && x.id && x.file)
}

export function saveIndex(list) {
  writeJson(INDEX_FILE, Array.isArray(list) ? list : [])
}

function loadUsage() {
  const u = readJson(USAGE_FILE, {})
  return u && typeof u === 'object' ? u : {}
}
function saveUsage(u) { writeJson(USAGE_FILE, u) }

export function getMaterialById(id) {
  return loadIndex().find(x => String(x.id) === String(id)) || null
}

// ── 路径安全 ────────────────────────────────────────────────────────────
// 只允许 materials/ 内的相对路径；拒绝绝对路径与 .. 穿越
export function safeMaterialRel(rel) {
  const raw = toPosix(rel).replace(/^\/+/, '')
  const norm = path.posix.normalize(raw)
  if (!norm || norm === '.' || norm === '..' || norm.startsWith('../') || norm.includes('..')) {
    throw new Error('非法素材路径')
  }
  return norm
}

export function materialPath(item) {
  const rel = typeof item === 'string'
    ? (getMaterialById(item)?.file || '')
    : (item?.file || '')
  const norm = safeMaterialRel(rel)
  const abs = path.resolve(MAT_DIR, norm)
  const root = path.resolve(MAT_DIR)
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('素材路径越界')
  return abs
}

export function relativeFile(item) {
  return safeMaterialRel(typeof item === 'string' ? item : item?.file)
}

// ── 角色推断 ────────────────────────────────────────────────────────────
function splitTerms(s) {
  return String(s || '').split(/[,，、\s]+/).map(x => x.trim()).filter(Boolean)
}
function inferCharacterFromName(fileName) {
  const base = path.parse(fileName).name
  const m = base.match(/^([^_\-—\s]{1,12})[_\-—\s]/)
  return m ? m[1] : ''
}

// ── 新增素材 ────────────────────────────────────────────────────────────
function buildEntry(buf, fileName, opts = {}, relDir = '') {
  const hash = sha1(buf)
  const idx = loadIndex()
  const dup = idx.find(x => x.hash === hash)
  if (dup) return { item: dup, duplicate: true }

  const character = String(opts.character || '').trim() || UNKNOWN_CHARACTER
  const dirPart = sanitizeName(relDir || character)
  const ext = path.extname(fileName).toLowerCase()
  const baseName = sanitizeName(path.parse(fileName).name)
  const safeName = baseName + ext

  ensureDir(path.join(MAT_DIR, dirPart))
  let rel = path.posix.join(dirPart, safeName)
  let n = 1
  while (fs.existsSync(path.resolve(MAT_DIR, rel))) {
    rel = path.posix.join(dirPart, `${baseName}-${n}${ext}`)
    n++
  }
  const abs = path.resolve(MAT_DIR, rel)
  fs.writeFileSync(abs, buf)

  const item = {
    id: hash.slice(0, 12),
    file: rel,
    name: String(opts.name || path.parse(fileName).name).trim() || path.parse(fileName).name,
    character,
    aliases: Array.isArray(opts.aliases) ? opts.aliases.filter(Boolean) : splitTerms(opts.aliases),
    tags: Array.isArray(opts.tags) ? opts.tags.filter(Boolean) : splitTerms(opts.tags),
    note: String(opts.note || ''),
    size: buf.length,
    hash,
    createdAt: Date.now(),
  }
  idx.push(item)
  saveIndex(idx)
  return { item, duplicate: false }
}

export function addFromFile(filePath, opts = {}) {
  const abs = path.resolve(filePath)
  if (!fs.existsSync(abs)) throw new Error('文件不存在')
  if (!isImageName(abs)) throw new Error('不是图片文件')
  const buf = fs.readFileSync(abs)
  if (buf.length > 10 * 1024 * 1024) throw new Error('图片超过 10MB')
  const character = String(opts.character || '').trim() || inferCharacterFromName(path.basename(abs)) || UNKNOWN_CHARACTER
  return buildEntry(buf, path.basename(abs), { ...opts, character }, opts.relDir || character)
}

export function addFromBuffer(buf, fileName, opts = {}) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('空文件')
  if (!isImageName(fileName)) throw new Error('不是图片文件')
  if (buf.length > 10 * 1024 * 1024) throw new Error('图片超过 10MB')
  const character = String(opts.character || '').trim() || inferCharacterFromName(fileName) || UNKNOWN_CHARACTER
  return buildEntry(buf, fileName, { ...opts, character }, opts.relDir || character)
}

// 递归导入目录：最近一级子目录名作为角色；根目录文件用文件名前缀推断
export function importDirectory(dirPath) {
  const root = path.resolve(String(dirPath || ''))
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error('目录不存在')
  }
  const result = { added: 0, duplicates: 0, skipped: 0, errors: [] }
  const walk = (dir) => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) {
      result.errors.push(`${dir}: ${e.message}`)
      return
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) { walk(full); continue }
      if (!ent.isFile() || !isImageName(ent.name)) { result.skipped++; continue }
      try {
        const relDir = path.relative(root, dir)
        const character = relDir ? path.basename(relDir) : (inferCharacterFromName(ent.name) || UNKNOWN_CHARACTER)
        const r = addFromFile(full, { character, relDir: relDir || character })
        if (r.duplicate) result.duplicates++
        else result.added++
      } catch (e) {
        result.errors.push(`${ent.name}: ${e.message}`)
      }
    }
  }
  walk(root)
  return result
}

// ── 修改 / 删除 ─────────────────────────────────────────────────────────
export function updateMaterial(id, patch = {}) {
  const idx = loadIndex()
  const i = idx.findIndex(x => String(x.id) === String(id))
  if (i < 0) return null
  const it = idx[i]
  if ('character' in patch && String(patch.character || '').trim()) it.character = String(patch.character).trim()
  if ('name' in patch && String(patch.name || '').trim()) it.name = String(patch.name).trim()
  if ('note' in patch) it.note = String(patch.note || '')
  if ('aliases' in patch) it.aliases = Array.isArray(patch.aliases) ? patch.aliases.filter(Boolean) : splitTerms(patch.aliases)
  if ('tags' in patch) it.tags = Array.isArray(patch.tags) ? patch.tags.filter(Boolean) : splitTerms(patch.tags)
  idx[i] = it
  saveIndex(idx)
  return it
}

export function removeMaterial(id) {
  const idx = loadIndex()
  const i = idx.findIndex(x => String(x.id) === String(id))
  if (i < 0) return false
  const it = idx[i]
  try {
    const abs = materialPath(it)
    if (fs.existsSync(abs)) fs.unlinkSync(abs)
  } catch {}
  idx.splice(i, 1)
  saveIndex(idx)
  const usage = loadUsage()
  if (usage[it.id]) { delete usage[it.id]; saveUsage(usage) }
  return true
}

export function recordUsage(id, bvid = '') {
  if (!id) return
  const usage = loadUsage()
  const key = String(id)
  const cur = usage[key] || { count: 0, lastAt: 0, lastBvid: '' }
  usage[key] = { count: Number(cur.count || 0) + 1, lastAt: Date.now(), lastBvid: String(bvid || '') }
  saveUsage(usage)
}

// ── 匹配 ────────────────────────────────────────────────────────────────
// 角色名 / 别名 / 标签 在文本中命中即打分；越长的词权重越高
export function matchMaterial(text) {
  const t = String(text || '').toLowerCase()
  if (!t.trim()) return []
  const out = []
  for (const it of loadIndex()) {
    const terms = [it.character, ...(it.aliases || []), ...(it.tags || [])]
      .map(x => String(x || '').trim()).filter(Boolean)
    let score = 0
    const hit = []
    for (const term of terms) {
      if (t.includes(term.toLowerCase())) { score += 10 + term.length * 2; hit.push(term) }
    }
    if (score > 0) out.push({ item: it, score, hit })
  }
  out.sort((a, b) => b.score - a.score)
  return out
}

// 命中才配：取最高分附近候选，优先用得少的、久未用的
export function pickMaterialForText(text) {
  const matches = matchMaterial(text)
  if (!matches.length) return null
  const topScore = matches[0].score
  const cands = matches.filter(m => m.score >= topScore * 0.8).slice(0, 8)
  const usage = loadUsage()
  const uOf = (m) => usage[m.item.id] || { count: 0, lastAt: 0 }
  cands.sort((a, b) => {
    const ua = uOf(a), ub = uOf(b)
    if (ua.count !== ub.count) return ua.count - ub.count
    if (ua.lastAt !== ub.lastAt) return ua.lastAt - ub.lastAt
    return b.score - a.score
  })
  return cands[0].item
}

// 给 Web 用的统计
export function materialStats() {
  const idx = loadIndex()
  const chars = new Map()
  for (const it of idx) chars.set(it.character || UNKNOWN_CHARACTER, (chars.get(it.character || UNKNOWN_CHARACTER) || 0) + 1)
  return {
    total: idx.length,
    characters: [...chars.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
  }
}
