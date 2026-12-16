// app.materials.js —— 角色二创素材库前端
// 依赖：/api/materials（列表/新增/导入目录/更新/删除/批量更新）、/api/materials/img
(function () {
  var items = []
  var stats = { total: 0, characters: [] }
  var selected = new Set()

  function $(id) { return document.getElementById(id) }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }
  function setStatus(msg) {
    var el = $('mat-upload-status')
    if (el) el.textContent = msg || ''
  }
  function fmtSize(n) {
    var x = Number(n || 0)
    if (x < 1024) return x + ' B'
    if (x < 1024 * 1024) return (x / 1024).toFixed(1) + ' KB'
    return (x / 1024 / 1024).toFixed(1) + ' MB'
  }

  window.loadMaterials = function () {
    fetch('/api/materials')
      .then(function (r) { return r.json() })
      .then(function (d) {
        items = (d && d.items) || []
        stats = (d && d.stats) || { total: items.length, characters: [] }
        selected.clear()
        renderCharOptions()
        matRender()
      })
      .catch(function (e) { setStatus('加载失败：' + e.message) })
  }

  function renderCharOptions() {
    var sel = $('mat-char-filter')
    if (!sel) return
    var cur = sel.value
    var opts = ['<option value="">全部角色</option>']
    ;(stats.characters || []).forEach(function (c) {
      opts.push('<option value="' + esc(c.name) + '">' + esc(c.name) + '（' + c.count + '）</option>')
    })
    sel.innerHTML = opts.join('')
    if (cur) sel.value = cur
    var st = $('mat-stats')
    if (st) st.textContent = stats.total ? ('共 ' + stats.total + ' 张 · ' + (stats.characters || []).length + ' 个角色') : ''
  }

  window.matRender = function () {
    var grid = $('mat-grid')
    var empty = $('mat-empty')
    if (!grid) return
    var kw = String(($('mat-search') || {}).value || '').trim().toLowerCase()
    var charFilter = String(($('mat-char-filter') || {}).value || '')
    var list = items.filter(function (it) {
      if (charFilter && it.character !== charFilter) return false
      if (!kw) return true
      var hay = [it.character, it.name].concat(it.aliases || [], it.tags || [], [it.note]).join(' ').toLowerCase()
      return hay.indexOf(kw) >= 0
    })
    if (!list.length) {
      grid.innerHTML = ''
      if (empty) empty.style.display = 'block'
    } else {
      if (empty) empty.style.display = 'none'
      grid.innerHTML = list.map(cardHtml).join('')
    }
    updateSelectedCount()
  }

  function cardHtml(it) {
    var checked = selected.has(it.id) ? ' checked' : ''
    return '<div class="mat-card" data-id="' + esc(it.id) + '">' +
      '<div class="mat-thumb"><img loading="lazy" src="' + esc(it.url || ('/api/materials/img?key=' + encodeURIComponent(it.file))) + '" alt="">' +
      '<label class="mat-check"><input type="checkbox" onchange="matToggle(\'' + esc(it.id) + '\')"' + checked + '></label></div>' +
      '<div class="mat-body">' +
      '<div class="mat-name" title="' + esc(it.file) + '">' + esc(it.name || it.file) + '</div>' +
      '<div class="mat-field"><span>角色</span><input class="mat-in-char" value="' + esc(it.character) + '"></div>' +
      '<div class="mat-field"><span>别名</span><input class="mat-in-alias" value="' + esc((it.aliases || []).join(',')) + '" placeholder="逗号分隔"></div>' +
      '<div class="mat-field"><span>标签</span><input class="mat-in-tags" value="' + esc((it.tags || []).join(',')) + '" placeholder="逗号分隔"></div>' +
      '<div class="mat-field"><span>备注</span><input class="mat-in-note" value="' + esc(it.note || '') + '"></div>' +
      '<div class="mat-meta">' + fmtSize(it.size) + '</div>' +
      '<div class="mat-actions"><button class="btn ghost" onclick="matSave(\'' + esc(it.id) + '\')">保存</button>' +
      '<button class="btn ghost" style="color:#ff4d4f" onclick="matDelete(\'' + esc(it.id) + '\')">删除</button></div>' +
      '</div></div>'
  }

  window.matToggle = function (id) {
    if (selected.has(id)) selected.delete(id)
    else selected.add(id)
    updateSelectedCount()
  }

  function updateSelectedCount() {
    var el = $('mat-selected-count')
    if (el) el.textContent = '已选 ' + selected.size
  }

  function cardInputs(id) {
    var card = document.querySelector('.mat-card[data-id="' + id + '"]')
    if (!card) return null
    return {
      character: (card.querySelector('.mat-in-char') || {}).value || '',
      aliases: (card.querySelector('.mat-in-alias') || {}).value || '',
      tags: (card.querySelector('.mat-in-tags') || {}).value || '',
      note: (card.querySelector('.mat-in-note') || {}).value || '',
    }
  }

  window.matSave = function (id) {
    var patch = cardInputs(id)
    if (!patch) return
    fetch('/api/materials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update', id: id, patch: patch }),
    }).then(function (r) { return r.json() }).then(function (d) {
      if (!d.ok) return setStatus('保存失败：' + (d.error || ''))
      setStatus('已保存')
      var it = items.find(function (x) { return x.id === id })
      if (it) {
        it.character = patch.character
        it.aliases = patch.aliases.split(/[,，、\s]+/).filter(Boolean)
        it.tags = patch.tags.split(/[,，、\s]+/).filter(Boolean)
        it.note = patch.note
      }
      renderCharOptions()
    }).catch(function (e) { setStatus('保存失败：' + e.message) })
  }

  window.matDelete = function (id) {
    var it = items.find(function (x) { return x.id === id })
    if (!confirm('删除素材 ' + ((it && (it.character + '·' + it.name)) || id) + ' ？')) return
    fetch('/api/materials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete', id: id }),
    }).then(function (r) { return r.json() }).then(function (d) {
      if (!d.ok) return setStatus('删除失败')
      selected.delete(id)
      loadMaterials()
    }).catch(function (e) { setStatus('删除失败：' + e.message) })
  }

  function fileToDataURL(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader()
      fr.onload = function () { resolve(fr.result) }
      fr.onerror = function () { reject(fr.error || new Error('读取失败')) }
      fr.readAsDataURL(file)
    })
  }
  function isImage(file) {
    if (file.type && file.type.indexOf('image/') === 0) return true
    return /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || '')
  }
  function postAdd(fileName, data, character) {
    return fetch('/api/materials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add', fileName: fileName, character: character || '', data: data }),
    }).then(function (r) { return r.json() })
  }

  async function uploadList(files, charOf) {
    var list = Array.prototype.slice.call(files || []).filter(isImage)
    if (!list.length) return setStatus('没有可上传的图片')
    var ok = 0, dup = 0, fail = 0
    for (var i = 0; i < list.length; i++) {
      var f = list[i]
      setStatus('上传中 ' + (i + 1) + '/' + list.length + '：' + f.name)
      try {
        var data = await fileToDataURL(f)
        var d = await postAdd(f.name, data, charOf ? charOf(f) : '')
        if (d && d.ok) { if (d.duplicate) dup++; else ok++ }
        else fail++
      } catch (e) { fail++ }
    }
    setStatus('完成：成功 ' + ok + '，重复 ' + dup + '，失败 ' + fail)
    loadMaterials()
  }

  window.matUploadFiles = function () {
    var input = $('mat-files')
    var char = String(($('mat-upload-char') || {}).value || '').trim()
    uploadList(input && input.files, function () { return char }).then(function () {
      if (input) input.value = ''
    })
  }

  window.matUploadDirFiles = function () {
    var input = $('mat-dir-files')
    var files = input && input.files
    uploadList(files, function (f) {
      var rel = String(f.webkitRelativePath || '')
      var parts = rel.split('/').filter(Boolean)
      // 取最近一级文件夹名作为角色：凡人二创/韩立/1.png → 韩立
      return parts.length >= 2 ? parts[parts.length - 2] : ''
    }).then(function () {
      if (input) input.value = ''
    })
  }

  window.matImportDir = function () {
    var dir = String(($('mat-import-dir') || {}).value || '').trim()
    if (!dir) return setStatus('请填写服务器目录路径')
    setStatus('正在递归导入：' + dir)
    fetch('/api/materials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'import-dir', dir: dir }),
    }).then(function (r) { return r.json() }).then(function (d) {
      if (!d.ok) return setStatus('导入失败：' + (d.error || ''))
      setStatus('导入完成：新增 ' + d.added + '，重复 ' + d.duplicates + '，跳过 ' + d.skipped + (d.errors && d.errors.length ? '，错误 ' + d.errors.length : ''))
      loadMaterials()
    }).catch(function (e) { setStatus('导入失败：' + e.message) })
  }

  window.matBulkCharacter = function () {
    var char = String(($('mat-bulk-char') || {}).value || '').trim()
    if (!char) return setStatus('请填写新角色名')
    if (!selected.size) return setStatus('请先勾选素材')
    fetch('/api/materials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'bulk-update', ids: Array.from(selected), patch: { character: char } }),
    }).then(function (r) { return r.json() }).then(function (d) {
      if (!d.ok) return setStatus('批量修改失败')
      setStatus('已更新 ' + d.updated + ' 张')
      loadMaterials()
    }).catch(function (e) { setStatus('批量修改失败：' + e.message) })
  }

  // 首次点开「素材」标签时加载
  document.addEventListener('click', function (e) {
    var tab = e.target && e.target.closest ? e.target.closest('.tab') : null
    if (tab && tab.dataset && tab.dataset.tab === 'materials') loadMaterials()
  })
  if (document.getElementById('pane-materials') && document.getElementById('pane-materials').classList.contains('active')) {
    loadMaterials()
  }
})()
