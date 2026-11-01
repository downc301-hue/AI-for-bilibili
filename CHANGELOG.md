# CHANGELOG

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