# CHANGELOG

## v0.10.10 — 2026-12-31

### 页面 hidden 时不硬试：快速跳过、不占 10 分钟节奏槽位

问题：Edge 页面处于 hidden（窗口不在前台/被遮挡/锁屏）时，评论区不会懒加载、视频也不播；原流程仍硬看 60 秒 + 反复重试 8 轮评论框（白耗约 2 分钟），还占掉一整轮 10 分钟节奏（12-31 上午 09:07–10:09 连续 7 次空转）。

**改动**
- `tools/lib/bsk-comment.mjs`：
  - 开页激活窗口失败且 `visibilityState === 'hidden'` → 直接 `browser-hidden-skip` 返回 exit 12（不进入看视频/找评论框流程）；`focusEdgeWindow` 返回 NOTFOUND 时不再白等 8 秒，改为 1 秒复读
  - `watchVideoFull` 轮询加入页面可见性检测：持续 hidden 6 秒即停播返回 `page-hidden`，上层直接跳过
  - 找评论框/子回复目标时若页面变 hidden：最多尝试激活 2 次，仍 hidden 即 `browser-hidden-skip` 跳过（原 8 轮重试）
  - 点发布前最后确认可见性，hidden 时放弃发布（避免 hidden 状态下发评被风控吞）
- `src/follow-await.mjs`：
  - exit 12 跳过时撤销目标占位（不把未发的视频标成已评）
  - `browser-hidden-skip` 跳过不占 10 分钟槽位：3 分钟后自动重试，页面恢复可见即可尽快补上；其它 exit 12（如浏览器离线）仍按原 10 分钟节奏

---

## v0.10.9 — 2026-12-28

### 模拟播放强制静音，不影响主人正常用电脑

主人要求：模拟看视频时记得开静音，不要发出声音。

**改动（`tools/lib/bsk-comment.mjs`）**
- 打开视频页后立即调用 `muteAllVideos`：把所有 `video` 设为 `muted=true` + `volume=0`，并挂 250ms 定时器兜底（防止 B 站播放器重建 video 元素/切集后恢复出声）
- `watchVideoFull` 播放/恢复播放时同样强制 `muted=true` + `volume=0`；轮询发现被取消静音或音量被调高时立刻重新静音

---

## v0.10.8 — 2026-12-28

### 全面出击：节奏评论可配置为每 10 分钟一条，多关键词 + 短视频优先 + 敏感话题过滤

主人定：从 2026-12-29 起全面出击，按每 10 分钟发一条评论的节奏，继续走浏览器模拟手动（先看视频再评论），不动敏感话题。

**改动**
- `src/follow-await.mjs`：
  - 评论间隔改为现读 `follow-config.json` 的 `commentIntervalMin`（默认 20，下限 3 分钟）；新增 `commentStartDate` 开始日期闸门（未到日期不发节奏评论）
  - 多关键词轮换搜索（`commentSearchKeywords`，结果缓存 5 分钟）；按发布时间搜第 2~3 页（约 30~90 分钟前发布，避开抢首评）；只保留发布 15 分钟~7 天内的视频
  - 敏感话题过滤 `SENSITIVE_TITLE_RE`：标题/UP 名命中政治、军事、国际、灾难、医疗、金融、宗教、民族、性别对立、擦边/带货/广告等直接跳过
  - 选片优先 8 分钟以内短视频（`commentMaxDurationSec`），保证 1.25x 看完 + 发评核验能贴合 10 分钟节奏
  - AI 短评增加 6 种语气轮换与敏感话题禁止项
  - 主循环睡眠对齐：发完一条后按「上次评论时间 + 间隔」到点即醒，避免 5 分钟轮询把节奏拖成 12~15 分钟
- `tools/lib/watch.mjs`：`searchVideos` 支持 `order` 参数（如 `pubdate`），返回值新增 `durationSec`

**配置（~/.doubao-bot/follow-config.json）**
- `commentStartDate: "2026-12-29"`
- `commentIntervalMin: 10`
- `commentMaxDurationSec: 480`
- `commentSearchKeywords`: 37 个泛兴趣安全关键词（保留「凡人修仙传 二创」，扩充动画/游戏/科技/科普/美食/旅行/萌宠/手工/绘画/摄影/健身/搞笑/音乐/舞蹈/影视/运动/汽车/学习等）

---

## v0.10.7 — 2026-12-26

### 主人 @ 回复改走浏览器传输层，修复「点了很久仍失败」

问题：`/api/reply-at` 走 `comment.mjs`（Node fetch 直发 `x/v2/reply/add`），B 站对 API 直发的子回复影子屏蔽——接口返回 code=0 + rpid，但 Cookie 视角 `state=17` 仅自己可见、匿名查不到；随后轮询核验 10+20+30+45+60=165s 才 exit 7，一次点击要等近 3 分钟仍失败。同时 `/api/at-me` 判重带 Cookie，会把影子回复误当「已回复」写进 at-processed，并把 `ownerReplyConsecFail` 推到 2（再失败一次触发 48h 冷却）。

**改动**
- `tools/lib/bsk-comment.mjs`：
  - 新增子回复模式（`root`+`parent`）：快照里按作者昵称 + 正文片段定位目标评论的「回复」按钮 → 点击 → 定位 `textbox "回复 @xxx"` → 激活 → 填入文案 → 点发布
  - 新增 `checkPublicChild`：匿名查 `x/v2/reply/reply` 核验子回复是否公开可见
  - `runBsk` 显式传 `BSK_HOME`（Web 服务以 SYSTEM 运行，bsk 用 Known Folder 定位 home 会落到 systemprofile，误报 `browser-offline`）
  - `browser-offline` 日志附带 `bsk status` 错误片段，便于排查
- `tools/commands/comment-browser.mjs`：新增 `--root --parent --author --content` 参数与子回复流程日志/结果文案
- `src/web.mjs`：
  - `/api/reply-at` 改为调用 `comment-browser.mjs`（浏览器模拟手动回复），root 取 `root_id`（楼中楼线程根）、parent 取 `source_id`；code 12 返回具体 `browser-*` 原因
  - `checkAlreadyReplied` 改为匿名视角查询（只认公开可见回复），避免把影子回复误标为已回复；root 优先 `root_id`
  - 修复 `/api/at-me` 中 `extractBv` 未 `await` 导致 bvid 返回 `{}`
- `public/app.atme.js`：按钮文案「生成中...」→「发送中...」

**验证（2026-12-26 21:24）**
- 真实回复 @ `1232756830937091`（BV1Poyaz8Ep4，root=328192539216）：HTTP 200，耗时约 36s
- 匿名 `reply/reply` 可见：rpid `328194292240`、mid `1184594322`、`state=0`，内容与文案一致
- `at-processed.json` 已写入该 id，`comment-guard.json` 中 `ownerReplyConsecFail` 归 0，whale-log 记录 `success:true verifiedState:0`

---

## v0.10.6 — 2026-12-22

### 评论风控测试：日记只记录点过发布的真发，并正确回写成功状态

问题：模拟跑（dry）没有点发布，却被写入分身日记为「已发送·未验证」，还计入了当日评论数；真发成功时希望后台明确显示「✓ 公开可见」。

**改动**
- `src/web.mjs`：`spawnCommentTool` 只在 `--go`（真发）时写 whale-log，模拟跑不再产生评论记录/统计；补充 `skipped`（exit 12 显示「⏭️ 已跳过」）
- 真发成功（浏览器路径 code=0、`[state-check] state=visible`）→ 记录 `success:true` + `verifiedState:0` + `rpid`，日记显示绿色「✓ 公开可见」
- 数据更正：清理 19:11 的 dry-run 误记录，补回 19:16 浏览器真发成功记录（rpid 327802587568，公开可见）

---

## v0.10.5 — 2026-12-22

### Web UI「评论风控测试」改为浏览器模拟手动发评

之前测试面板走 `tools/commands/comment.mjs`（Node fetch 直接 POST `/x/v2/reply/add`），与日常发评路径不一致，且 API 路径容易被影子屏蔽、测不准。现改为与生产同一传输层（bsk 驱动 Edge 模拟手动点击发布）。

**改动**
- `tools/commands/comment-browser.mjs`（新增）：命令行入口，校验 `browserComment.enabled` 与活跃账号/Edge 登录账号一致性 → 调 `sendCommentViaBrowser` → 按 code 0/7/9/12 输出中文结果（`--dry` 干跑到定位发布按钮不点击；`--go` 真实点击发布并匿名核验公开性）
- `src/web.mjs`：`/tools/comment` 路由改为调用 `comment-browser.mjs`
- `public/index.html`：面板说明、按钮文案与真发提示更新为浏览器模拟手动发评
- `public/app.tasks.js`：确认/进度/结果 toast 适配浏览器路径（dry 看 `[dry]`/模拟完成，go 区分公开/风控/浏览器不可用跳过）

---

## v0.10.4 — 2026-12-20

### 修复「所有评论都没发出去」（exit 12 浏览器传输不可用）

现象：12-18 下午起评论全部失败，日记显示红色「❌ 发送失败」；实际是 exit 12 跳过。两个原因叠加：
1. **bsk daemon 挂了**（bsk 升级到 0.7.0 / Edge 重启后没再起来）→ `findEdgeBrowser()` 找不到已连接 Edge → 直接 exit 12（日记过程摘要显示「未发布 · 浏览器传输不可用」）。
2. **Edge 主窗口最小化时页面一直 hidden**：bsk 新开的窗口即使拉到前台，Chromium 仍判 hidden → 视频 0/0s 不播放、评论区不懒加载 → 等满 20 分钟软上限后找不到评论框 → exit 12（摘要显示「卡在 watch」）。

**修复**
- `tools/lib/bsk-comment.mjs`：`focusEdgeWindow` 先恢复所有最小化的 Edge 窗口（`IsIconic → ShowWindow SW_RESTORE`）再激活点击，最小化状态下实测干跑通过
- `tools/lib/bsk-comment.mjs`：`watchVideoFull` 播放 60s 仍停在 0s 时提前放弃观看（不再空等 20 分钟）；超时分支回传实时读到的时长（不再显示 0）
- `src/run-task-direct.mjs`：浏览器传输不可用的过程摘要带上原因首行（如 `browser-offline`）
- `public/app.core.js` / `src/web.mjs` / `public/app.report.js`：exit 12 跳过记录显示灰色「⏭️ 已跳过」，不再误标「发送失败」
- 运维：重新拉起 bsk daemon（v0.7.0），Edge 扩展已重新连接

---

## v0.10.3 — 2026-12-18

### 修复「风控吞了」误判（评论其实公开可见）

现象：BV1F8416eEWT 节奏评论（带颜文字）刚发出时被判 `核验=shadow`，日记显示红色「⚠️ 风控吞了」并触发当日装饰型冷却；实际评论在公开区可见（匿名列表按 rpid 可查到）。

根因：`checkPublic()` 在点击发布后约 10 秒就查匿名公开列表，而 B 站列表刷新/审核有延迟 —— 一次没查到就返回 `shadow` → exit 7 → 直接判假成功并处罚（装饰型冷却/熔断）。

**修复**
- `tools/lib/bsk-comment.mjs`：发评后匿名核验改为轮询等待（约 60s，逐步拉长间隔），期间一旦可见立即判成功；视频只对 `mode=2` 最新列表多翻几页，`mode=0/3` 降为兜底少翻页以缩短轮询
- `src/follow-await.mjs`：新增 `runPendingCommentRechecks()` 延迟复核 —— 发评后 1 分钟~3 小时内每 4 分钟按 rpid 匿名复核一次（最多 10 次）；确认可见后自动回写日记（改判成功、加 `recheck.visible`、更正过程摘要里的「核验=shadow」），并撤销误判带来的熔断与当日装饰型冷却
- `public/app.core.js` / `src/web.mjs` / `public/app.report.js`：UI 优先展示复核结论（`✓ 复核可见` 绿色徽章），日记接口与日报动作透传 `recheck`
- 顺带：探针评论记录补写 `rpid`

---

## v0.10.2 — 2026-12-16

### 日记「已发送·未验证」「待验证」误标修复

现象：评论实际已公开（匿名核验 `visible`、exit 0、有 rpid），分身日记仍显示橙色「已发送·未验证」；旁边还跟着一条永远「待验证」的发评意图记录。

根因：浏览器传输层输出的是文字 `[state-check] state=visible|shadow|unknown`，而日记落盘沿用了 API 路径的数字正则 `state=(-?\d+)`，匹配不上导致 `verifiedState` 恒为 `null`；前端在 `verifiedState==null && success===true` 时回退成「已发送·未验证」。另外专栏评论和主人视频补评落最终记录时没有写 `verifiedState`；发送前的 `phase:'intent'` 记录属于意图日志，不该显示「待验证」徽章。

**修复**
- `tools/lib/bsk-comment.mjs` 导出 `parseVerifiedState()`：兼容数字与文字核验结果（`visible→0`、`shadow→7`、`unknown→null`）
- `follow-await.mjs` / `web.mjs` 所有落盘处统一改用该解析（节奏评论、专栏评论、主人视频补评、探针评论、主人 @ 回复、工具测试）
- 专栏评论、主人视频补评补写最终 `kind:'comment'` 记录（含 `verifiedState`、`rpid`、`fakeSuccess`）
- 前端 `evtStatusHtml`：`phase==='intent'` 不再显示「待验证」徽章；日记接口透传 `phase`，今日统计/动作列表不计入意图记录
- 面板/日报中评论链接同时兼容 `cv` 专栏地址

---

## v0.10.1 — 2026-12-16

### 评论卡在「找不到评论框」修复（重点）

现象：守望「半天没动静」，人工去点浏览器窗口也没用；日记里那条是 `观看 xxx/xxxs · 未发布（卡在 box）`，exit 12。

根因是页面被判 `visibilityState=hidden`（窗口最小化/被别的窗口盖住）→ B站评论区懒加载不触发 → snapshot 里没有 textbox。旧实现三个坑：

- 只按页面标题找 Edge 窗口，Agent 窗口标题还停在上一页时挑错窗口（实测挑到另一个 hwnd）
- 激活后只等 1.5s 就判定失败，Chromium 重算可见性通常要 1~3s
- `tab select` 会重置控制上下文，旧代码没重新 `sync` 就 `evaluate`，直接报 `control context no longer belongs`

**修复（tools/lib/bsk-comment.mjs）**
- 选窗口：标题匹配优先，对不上退回「面积最大的 Edge 窗口」；日志带标题/是否前台
- 激活后轮询 8s 观察 `visibilityState`；仍 hidden 则 `tab select` → 重新 `sync` → 轮询；再不行二次激活
- 找评论框的 8 次重试中，页面一旦又变 hidden 会自动重新拉回前台（被其他程序遮挡也能自愈）
- 失败日志带 `vis=` 状态；点击/填充/发布被人手接管时提示「人工正在操作该页，别动那个窗口」
- 实测：窗口最小化时 `hidden → 激活 → tab select → 再激活 → visible`，评论框定位成功；真实发评 rpid 327197078912 匿名可见

**顺带**
- `run-task-direct.mjs`：看完视频先写一条日记「看完 x/y s，开始找评论框」，长视频期间能看出还在跑，不是没动静
- 人工介入注意：手动点那个 Edge 窗口会被 bsk 判为「人工接管」，Agent 动作挂起（浮条显示「现在由你操作」）；要么点「交给 Agent」，要么别碰它

---

## v0.10.0 — 2026-12-16

### 评论改走浏览器传输层 + 专栏（图文）四件套（重点）

v0.9.7 之后又攒了一批实战结论：API 发评被影子拦截，瓶颈在**请求路径**——同一条评论换到真实浏览器里点「发布」就能公开。这一版把评论彻底切到浏览器传输层，并补上专栏的点赞/收藏/转发/评论。

**浏览器传输层（tools/lib/bsk-comment.mjs，新增）**
- 用本机 bsk CLI 驱动登录小号的 Edge：open → snapshot 定位评论框 → 真实鼠标 click → fill → click 发布 → 读 rpid → 匿名核验，全程无人工
- 发评前修页面可见性：只 `SetForegroundWindow` 不够（Chromium 仍判 `visibilityState=hidden`，评论区懒加载不触发），改为前置窗口 + 向标题栏注入真实鼠标点击 + `tab select` 复检，实测评论框稳定出现
- bsk daemon pid 陈旧自愈：遇到 `daemon.json pid X does not match IPC daemon pid Y` 按报错回写 pid 再重试，解决反复误判「浏览器离线」（exit 12）
- 评论超时按视频时长自适应：1.25x 全片观看 + 收尾开销，下限 420s、软上限 20min，取代固定 330s（此前 620s/504s 的长视频评论全被 SIGKILL）
- 发评过程写日记：点击发布前先落「发评意图 · 待验证」，结束后写结果行（rpid / 核验结论），面板和日记里能直接看到走到哪一步
- 匿名核验支持专栏：走 `/x/v2/reply?type=12&oid=cv&sort=2` 老分页接口

**专栏（图文）支持**
- 评论：read/cv 页与视频页同用 `bili-comments` 组件，复用浏览器传输层（replyType=12）
- 点赞 `like-article.mjs`、收藏 `fav-article.mjs`（`/x/article/favorites/add`；`resource/deal?type=12` 会 code 0 + success_num 0 静默失败）、转发 `repost-article.mjs`
- 转发走 `x/dynamic/feed/create/dyn` + `scene=4` + `web_repost_src.dyn_id_str`：旧接口 `dynamic_repost/v1/dynamic_repost/repost` 已下线（返回 HTML 404）
- 主人作品自检 `runOwnerSelfCheck` 同时拉 `type=video` 和 `type=article` 两条动态流；新专栏按「3 天内发布、单轮最多 3 篇」补 点赞→收藏→转发→评论，专栏评论只在浏览器通道发（不再拿空 bvid 走视频任务），评论节流改为最多短暂等待 3 分钟而不是直接丢弃

**素材库（新增）**
- 角色二创素材库：Web UI 新增「素材」Tab，支持批量上传 / 文件夹上传 / 服务器目录递归导入、按角色筛选、批量改角色
- 评论命中角色名/别名时自动匹配对应角色图片配图（仅顶层评论可带图），素材与使用记录在 `tools/lib/materials.mjs`

**定时任务可靠性**
- 任务体检简报：每天 09:00 生成（账号 Cookie 是否有效 / 最近任务成败 / 下次触发时间），Web UI 任务 Tab 可查看与手动刷新
- 任务触发前 60 分钟做 Cookie 预检，失效提前告警，不必等到点才被跳过
- 任务运行锁：任务执行期间 `follow-await` 冻结节奏评论，避免 activeId 串号
- 任务结果写 whale-log，面板日记可直接追溯；评论 rpid 落盘（exit 9 也落），方便事后回查是否公开
- 主人 @ 回复熔断独立于主动节奏评论：连续 3 次 exit 7 才停 48h，单次被吞不牵连主动评论
- 凭据导入补齐 DedeUserID / `_uuid` 等浏览器指纹字段，发请求更像真实浏览器

---

## v0.9.7 — 2026-11-01

### 评论影子拦截实锤 + 验证链路匿名化（重点）

13 条样本三视角对照实锤：小号第三方视频评论 **100% 被影子拦截**——接口 `code=0`、作者视角 `state=0`、自己可见，但匿名/第三方视角下评论根本不存在。B站对发布者做了完整伪装，带发布者 Cookie 的 `state=0` 不可信。

**核心修复**
- 评论可见性验证全部改为**匿名（不带任何 Cookie）** 查询 `/x/v2/reply/main?mode=3`，按时间排序、3 秒间隔、重试 3 次，查不到 rpid 才是被吞（tools/lib/at-reply.mjs、tools/commands/comment.mjs）
- 匿名 `/x/v2/reply?ps=30` 会报 `-400`，统一改用 `/x/v2/reply/main?mode=3&next=0&plat=1`
- 12045 错误码日志明确标注"该视频评论区风控，账号未封"

**熔断分级（follow-await.mjs）**
- exit 7（假成功/仅自己可见）→ 当日立即熔断
- exit 8（Cookie 失效/未登录）→ 跳过不计熔断
- 单条被拦（exit 6）不再全天停摆，累计 3 次失败才熔断

**探针模式（新增）**
- 开关文件 `~/.doubao-bot/comment-probe-mode.json`，每次评论前现读、改完即时生效无需重启
- 开启时：第三方视频主动评论每天只发 1 条当探针（匿名验证探风控是否松开），主人视频补评暂停
- 三连 / 弹幕 / 每日投币 / 回主人 @ 照常；探针计数存 `~/.doubao-bot/comment-probe.json`
- 探针真成功日志提示风控可能已松开，改 `enabled:false` 恢复

**抢楼直达任务（run-task-direct.mjs）**
- 登录态预检：发送前查 nav，Cookie 失效直接 exit 8 跳过，不白跑不污染熔断
- 预检请求放 spawnSync 子进程执行，规避 Node 20+ 主进程 fetch 后 `process.exit()` 触发 libuv 断言崩溃（exit 3221226505）的坑
- 新增任务级 `noMeme` 开关（Web UI 任务编辑器有勾选框）：纯文字发送，避免"固定模板+带图"风控组合
- 三个番剧任务（凡人修仙传/罗小黑战记/牧神记）补直达模板 + noMeme，0 token 直发，不进待审队列

**运维**
- 待审队列 4 条过期草稿清空（备份 `pending-replies.json.cleared-20261101`）
- `.trae/HANDOFF.md` 新增第 0 节"当前运营模式：探针模式"，交接必读
- **限额拦截误标修复**：comment.mjs 无条件打印 `[限额闸]` 标签（通过也打），检测器靠找字样 → **35 条真实成功全被误标"限额拦截"**；标签改名"限额检查"+ 判定改用退出码 2/拒绝发送字样；35 条历史记录已修正（备份 whale-log.jsonl.bak-quota-20261102），30 条真拦截保留
- **计数徽章双向不可信实证**：馆长视频多计（账面 25/可见 12，13 条被吞含 12 条普通用户）、主人视频少计（账面 0/实际 1）——徽章数据源 view API `stat.reply`，判可见性只看列表
- **互关豁免假说（1:14）**：主人视频下唯一一条评论三视角真公开，第三方 14 条全灭——探针必须继续发第三方视频
- **验证不可达区分（exit 9）**：B 站对高频 IP 整机拦截 reply 接口（HTML 反爬页/code≠0），"列表不可达"不再是"假成功"——exit 9 不计熔断、不烧探针；修复 comment.mjs 被拦时错误包被当"空列表"误判 exit 7 的反向 bug
- **历史复核工具** `tools/recheck-history.mjs`：逐条匿名复核 whale-log 历史记录（翻页覆盖发评时刻才算证据，无证据搁置），可见保留、查不到改判假成功；dry 默认，--go 回写并自动备份

---

## v0.9.6 — 2026-10-31

### 每日投币可靠性修复（重点）

修复 B 站 Space API 反爬拦截导致每日投币失败的问题，新增多层 fallback 容错链：

**Bug 修复**
- **Space HTML 解析正则写错**：`/window\.__INITIAL_STATE__\s*=\s*"/` 匹配引号开头，但 B 站 SPA 页面实际是 JSON 对象。改为 `{` 大括号匹配 + 深度计数法正确提取完整对象（src/follow-await.mjs:719）
- **arc API 反爬不重试**：遇到 HTTP 412 反爬抛异常后 catch 里直接 `break`，内层循环一次就结束。改为 3 次重试，前两次间隔 10s（src/follow-await.mjs:794）
- **arc API 请求头太简陋**：只有 UA + referer + cookie，像裸奔一样。加完整 `sec-ch-ua`、`sec-fetch-*`、`origin`、`accept-language` 等真实浏览器头，referer 也改为视频列表页（src/follow-await.mjs:778）

**新增配置**
- `config.json` 里设 `bili.coinBvid = "BVxxxxxx"` 可固定投币目标，最高优先级，彻底绕过所有反爬/动态抓取问题
- 三层 fallback 链：关注流 type=video 翻 10 页 → Space HTML 解析 → Space arc 多账号限流重试

### 代码清理
- 删除 27 个临时/诊断脚本（`_diag-*`、`_space-*`、`_dbg*` 等）
- 删除 git author 重写一次性脚本（`fix-authors-round2/3.ps1`、`fix-git-authors.ps1`、`.mailmap`）
- DAY11/DAY12 内部简报移至 `article/` 目录归档

---

## v0.9.5 — 2026-10-31

### 分身日记筛选栏（新增）
- 日记面板顶部筛选栏：评论 / 三连 / 弹幕 / 工具 / 想法 / 其他，6 个 checkbox 可自由组合
- 一键唤醒运行日志面板同样加入筛选栏，实时日志流即时过滤
- 筛选状态联动，改动 checkbox 自动触发重渲染，无需刷新页面
- 事件分类映射：comment→评论 / tool_call+archive→三连 / tool_call+danmu→弹幕 / tool_call 其他→工具 / thought/feeling→想法 / 剩余→其他

### 评论状态标签（补全）
- 日记事件中 `kind=comment` 的条目，标签栏右侧自动渲染状态徽章
- 状态优先级：限额 → 假成功 → 风控中/公开/已过审（verifiedState）→ 成功 → 失败 → 被控 → 未知
- 修复后端 `groupWhaleLog` 未透传 `verifiedState` 字段的问题，之前概览面板有状态、日记面板没有
- 修复 `evtStatusHtml` 前端判断逻辑，与概览面板逻辑对齐

### Bug 修复
- 修复筛选栏选中态外层嵌套小胶囊的"套娃"样式，改为单层 chip 直接染主题色
- 修复筛选栏未选中态文字颜色过暗（`--c-text-mid`）看不清，改用 `--c-text-title` 主色并加深边框

---

## v0.9.4 — 2026-10-29

### 品牌设置面板（新增）
- Web UI 左上角品牌名称/Logo 完全可定制，无需改代码
- 首次访问自动弹出引导弹窗，老用户可从概览页 chip / 设置 tab / 顶栏小编辑图标随时进入
- 内置 15 个主流 AI 品牌真实 Logo（`logo/` 目录），支持上传自定义图片
- 全部前端 localStorage 存储，零后端依赖
- 品牌图标从 `public/mascot/` 立绘改为 `logo/` 真实品牌 Logo
- 后端新增 `/logo/*` 路由 + `LOGO_ALIAS` 映射表，前端只用英文路径，磁盘可存中文文件名

### 前端视觉统一
- 所有 card 标题前的 iconfont 图标全部清除，视觉对齐
- 按钮/tab/快捷操作等功能性图标保留
- iconfont CDN 换为阿里新地址 `//at.alicdn.com/t/c/font_5245637_fw16dqjm5ek.css`
- 品牌设置面板 emoji 全部替换为 iconfont 图标（icon-theme / icon-edit / icon-seedance / icon-link / icon-refresh / icon-check）

### 风控修复
- 评论 state 验证接口从错误的 `/x/v2/reply/message?mode=3` 改为 `/x/v2/reply/wbi/main`（遍历公开评论列表）
- 找不到 rpid 或 state≠0 判定为假成功，exit(7) 退出码，whale-log 记录 fakeSuccess/verifiedState
- 带图评论假成功自动降级为纯文字发送，避免整条丢失

### 颜文字自动追加
- `KAOMOJI_POOL` 26 个精选颜文字，三条评论路径（关键词/模板/AI）统一自动追加

### 引流策略
- 非主人视频评论必须 @ 主人，主人自身视频评论移除 @ 主人

### 运维
- `ecosystem.config.cjs` 清理原作者 Linux 硬编码路径，cwd 改为 `__dirname`
- 每日投币从 idle 分支移到主循环开头，天天必跑

---

## 2026-10-29 账号保护：每日探活 + 风控熔断

- follow-await 新增 comment-guard 熔断机制，不再完全停评
- 逻辑：每天自动重置，允许发 1 条评论探活；如果被控（exit≠0 或 fakeSuccess）→ 今日剩余评论全部跳过 → 次日自动恢复探活
- 熔断状态存 `~/.doubao-bot/comment-guard.json`，按日期自动轮转
- 原因：10-28 20:10 起连续评论被控，state=14/17 风控频繁触发，先保护账号