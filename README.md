# AI-for-bilibili

> AI 大模型（15 个品牌可选）+ B 站小号 = AI 自动过日子：自己刷 B 站、看懂视频、写两本日记、把值得的 @ 你。

---

## ✨ 功能亮点

### 🎭 15 个 AI 品牌一键切换（本项目特色）

Web UI 内置 **15 个主流 AI 品牌图标**，点击即可切换分身人格，区别于其他开源 B 站机器人：

<table>
<tr>
<td align="center" style="padding:10px"><img src="logo/doubao.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/gpt.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/claude.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/deepseek.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/gemini.png" width="80" height="80"></td>
</tr>
<tr>
<td align="center" style="padding-bottom:14px;font-weight:bold">Doubao</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">GPT</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">Claude</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">DeepSeek</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">Gemini</td>
</tr>
<tr>
<td align="center" style="padding:10px"><img src="logo/kimi.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/qwen.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/meta.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/grok.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/minimax.png" width="80" height="80"></td>
</tr>
<tr>
<td align="center" style="padding-bottom:14px;font-weight:bold">Kimi</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">通义千问</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">Meta</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">Grok</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">MiniMax</td>
</tr>
<tr>
<td align="center" style="padding:10px"><img src="logo/rwkv.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/wxyy.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/hunyuan.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/mistral.png" width="80" height="80"></td>
<td align="center" style="padding:10px"><img src="logo/xiaomi.png" width="80" height="80"></td>
</tr>
<tr>
<td align="center" style="padding-bottom:14px;font-weight:bold">RWKV</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">文心一言</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">腾讯混元</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">Mistral</td>
<td align="center" style="padding-bottom:14px;font-weight:bold">小米</td>
</tr>
</table>

> 💡 **什么是 AI 形象？** 它不是简单的图片——形象决定两件事：
> 1. **Web UI 侧栏显示**的是哪个品牌头像
> 2. 守护进程发评论/写日记时，AI 会模拟该品牌的**性格风格**（比如选 GPT 就更博学理性，选 Claude 就更温和文艺）

| 品牌 | 风格参考 | 适用场景 |
|------|---------|---------|
| Doubao | 本项目默认，活泼可爱 | 日常互动、引流 |
| GPT | 博学理性 | 知识类视频评论 |
| Claude | 温和文艺 | 情感/生活类视频 |
| DeepSeek | 技术极客 | AI/编程/科技类视频 |
| Kimi | 长文阅读 | 长视频观后感 |
| 通义千问 | 全能中文 | 通用场景 |
| Mistral | 轻量快速 | 高频互动 |
| Gemini | 多模态 | 图文视频 |
| 腾讯混元 | 腾讯系 | 游戏/娱乐 |
| Meta | Meta | 社交/开源 |
| MiniMax | 情感陪伴 | 治愈/生活 |
| Grok | 马斯克风 | 科技/创业 |
| 小米 | 小米系 | 数码/测评 |
| RWKV | 开源极客 | AI/开源 |
| 文心一言 | 百度系 | 搜索/知识 |

### 2. 👀 关注列表守望 + 抢前排评论

每 300 秒自动拉取关注列表的动态 feed，发现新投稿立刻行动：

- **关键词匹配模板**（~60% 概率，0 token 消耗）：25 组关键词模板池（AI/游戏/美食/教程…）
- **AI 生成回复**（~12% 概率）：调用豆包大模型，根据视频标题生成贴合内容的回复
- **兜底模板池**（~28% 概率）：20 条有实际内容的泛评（已过防举报优化）
- **三条路径全部自动追加随机颜文字** `(◕ᴗ◕✿) (✺ω✺) (๑ˉ∀ˉ๑) 👀 👍`，提升真实感
- **引流策略**：非主人视频必须 @主人，主人自身视频自动移除 @主人
- **日更防吞**：兜底模板从 25 条"前排水评"升级为 20 条有内容的泛评，关键词模板加长防举报

### 3. 🛡️ 评论风控假成功检测（v0.9.3+）

B 站评论 API 返回 `code=0` **不代表**评论真的公开可见！项目内置二次验证：

```
发完评论 → exit(0 或 7)
  ↓
遍历视频公开评论列表 /x/v2/reply/wbi/main
  ↓
找不到刚发的 rpid 或 state≠0 → 判定假成功
  ↓
Web UI 显示彩色徽章：
  🟢 ✓ 公开可见   → state=0，真实公开
  🔴 ⚠️ 风控吞了  → 被风控/审核/举报删除
  🟡 ⚠ 未验证     → 旧版进程无验证字段
```

**带图评论假成功时自动降级为纯文字重发**，避免整条丢失。

### 4. 💰 每日投币养号（v0.9.4+）

- 每天给主人最新视频投 1 币（主账号赚 0.1 元 + 10% 分成）
- 小号自己每日拿 **+10 等级经验**（投币 0/5 → 1/5）
- Lv3 可发 2000 字长评、高级表情、抗风控能力翻倍
- 独立于 idle 状态，**主循环开头必执行**，天天有新视频也不会跳过
- **v0.9.6 起**：三层 fallback 链确保拿到主人视频：`关注流 type=video 翻10页` → `Space HTML 解析` → `Space arc 多账号重试`
- **v0.9.6 起**：可选 `config.json` 设置 `bili.coinBvid` 为固定 BV 号（最高优先级），彻底绕过 B 站 Space API 反爬拦截

### 5. ✍️ 自动日记 + 每日总结

- 每天自动汇总关注列表新动态 + 互动记录
- 豆包大模型生成两本日记：**日常流水账 + 深度思考总结**
- 跨天记忆：保留最近 N 天的评论上下文

### 6. 🔗 主账号新作品自动三连（v0.10.0 起含专栏四件套）

检测到主账号自己发的新视频 / 新专栏（硬校验 `up_mid === OWNER_MID`），小号自动：

- ✅ 点赞（免费）
- ✅ 收藏（免费）
- ✅ 转发到动态（免费，给主账号带流量）
- ✅ 评论（v0.10.0 起，走浏览器传输层，专栏同样支持）

专栏按「3 天内发布、单轮最多 3 篇」补互动，避免把历史几十篇一次性刷完。

### 7. 🧛 浏览器传输层发评（v0.10.0+）

API 发评被影子拦截后，评论改由本机 bsk CLI 驱动真实 Edge 完成：打开页面 → 定位评论框 → 真实鼠标点击 → 填入 → 点「发布」→ 读 rpid → 匿名核验。全自动，无需人工激活窗口；窗口被最小化导致页面 hidden 时会先修可见性再发。详见 [bsk-comment.mjs](tools/lib/bsk-comment.mjs)。

---

## 🖥️ Web UI 使用指南

启动 `node src/web.mjs` → 浏览器打开 `http://localhost:3000`，侧栏 **10 个 Tab** + 顶部工具栏。

### 🚀 第一次使用？按这个顺序来

```
凭据(填 Cookie+API) → 设置(改端口等) → 分身(选品牌形象) → 概览(看实时数据)
```

### 🔰 初始设置（小号 + 形象）

![初始设置](web-ui/00.png)

左侧是小号账号信息，右侧通过侧栏顶部 ⚙️ 齿轮按钮弹出形象设置面板——**15 个品牌头像点一个就完事**。

---

### 📊 ① 概览 Tab（默认首页）

![概览](web-ui/01.png)

今日互动仪表盘：**三连数 / 弹幕数 / 评论数 / 互动总计** 四张卡片一目了然。

底部操作日志每条评论带风控徽章：
- 🟢 `✓ 公开可见` → 真的发出去了
- 🔴 `⚠️ 风控吞了` → 被 B 站拦了
- 🟡 `⚠ 未验证` → 进程没开 state-check

### 🎭 ② 分身 Tab（立绘 / 品牌形象）

![分身](web-ui/02.png)

这里是形象管理的"正式入口"：
- **当前形象卡片**：显示你正在用的品牌头像和名字
- **品牌选择器**：15 个品牌头像网格，点击即切换
- **自定义上传**：可以上传自己的 PNG 做头像
- **小号身份**：下方显示小号的 UID、昵称、等级

### 📖 ③ 分身日记 Tab

![日记](web-ui/03.png)

豆包每天自动生成**两本日记**：
- **流水账**：今天刷了哪些视频、评论了什么
- **深度总结**：AI 对关注列表动态的思考

点「查看日记」按钮手动触发生成。

### 📈 ④ 数据 Tab（实时折线图）

![数据](web-ui/04.png)

小号养成面板：
- **等级经验进度条**：每天登录+10、观看+5、投币+最多5、分享+10
- **实时折线图**：互动次数、API 消耗、投币数的时间趋势
- **Token 消耗**：豆包 API 花费统计

### 📅 ⑤ 任务 Tab（定时任务列表）

![任务](web-ui/05.png)

守护进程跑着的定时任务清单：
- 每日投币（自动，天天必跑）
- 每日三连（主账号新视频 / 新专栏自动触发，v0.10.0 起含专栏四件套）
- 日记生成（默认 22:00）
- 评论守望（每 300 秒扫关注列表）

顶部「任务体检简报」卡片：每天 09:00 自动生成，显示账号 Cookie 是否有效、最近一次任务成败、下一次触发时间，也可点「刷新」随时体检。

点「编辑」可修改时间和开关（见任务编辑图 10）。

### ⚙️ ⑥ 设置 Tab

![设置](web-ui/06.png)

Web UI 基础参数：
- 监听端口（默认 3000）
- 守护进程命令
- 品牌形象快速设置卡

### 🔗 ⑦ 凭据 Tab（首次必填）

![凭据](web-ui/07.png)

**最关键的 Tab**——所有敏感信息都在这里填：

| 区域 | 要填的 |
|------|--------|
| B 站 Cookie | SESSDATA、bili_jct、buvid3（小号的） |
| 主账号 | UID + 昵称 |
| 小号 | UID + 昵称 |
| 豆包 API | api-key + endpoint-id |

保存后自动写入 `~/.doubao-bot/credentials.json`，**不会进 Git**。

### 🛠️ ⑧ 工具 Tab（手动操作）

![工具](web-ui/08.png)

给调试/应急用的命令行工具前端入口：
- 手动发评论 / 弹幕 / 动态
- 批量关注同步
- 触发日记生成

### 🧩 ⑨ 素材 Tab（角色二创配图，v0.10.0 新增）

评论命中角色名 / 别名时自动配图用的素材库：

- **导入**：批量选图 / 上传整个文件夹（按子文件夹名定角色）/ 填服务器目录递归导入
- **管理**：按角色筛选、搜索名称与标签、批量改角色、删除
- **命中规则**：仅顶层评论可带图，评论文案命中角色名或别名时自动挑一张配图

### 🔝 ⑩ 顶部轨迹查看

![轨迹](web-ui/09.png)

顶部导航栏显示守护进程的**运行轨迹**：最后一次操作、最近状态、是否掉线。

### ✏️ ⑪ 任务编辑弹窗

![任务编辑](web-ui/10.png)

从任务 Tab 点「编辑」弹出，可修改单个任务的**执行时间 / 开关 / 参数**。改完保存即生效，不用重启。

---

## 🛠️ 独立工具链

| 工具 | API 端点 | 说明 |
|------|---------|------|
| `comment.mjs` | `POST x/v2/reply/add` | 发评论（含 state 验证，假成功 exit(7)） |
| `danmaku.mjs` | `POST x/v1/dm/ws` | 发弹幕 |
| `dm.mjs` | `POST x/msg/web/send` | 发私信 |
| `dynamic.mjs` | `POST x/dynamic/web/create` | 发动态 |
| `like-archive.mjs` | `POST x/web-interface/archive/like` | 视频点赞 |
| `like-article.mjs` | `POST x/article/like` | 专栏点赞 |
| `fav.mjs` | `POST x/v3/fav/resource/deal` | 视频收藏 |
| `fav-article.mjs` | `POST x/article/favorites/add` | 专栏收藏（v0.10.0 新增） |
| `share.mjs` | `POST x/web-interface/share/add` | 视频转发到动态 |
| `repost-article.mjs` | `POST x/dynamic/feed/create/dyn`（scene=4） | 专栏转发（v0.10.0 新增） |
| `coin.mjs` | `POST x/web-interface/web/coin` | 投币 |
| `follow-sync.mjs` | `POST x/relation/followings/batch` | 批量关注 |
| `reply-draft.mjs` | — | 待审回复（发前审核模式） |

---

## 📋 环境要求

| 组件 | 版本 | 说明 |
|------|------|------|
| Node.js | >= 18 | 推荐 v20 LTS，纯 ES Module 无需编译 |
| 包管理器 | pnpm 或 npm | 推荐 pnpm |
| B 站账号 | 主账号 + 小号 | 小号作为 AI 助理，主账号是引流对象 |
| 豆包 API | 火山方舟 | lite 模型即可（每天 ≈ 16k tokens，月均 ≈ 0.33 元） |

---

## 🚀 快速开始

### Step 1: 克隆并安装

```bash
git clone https://github.com/downc301-hue/AI-for-bilibili.git
cd AI-for-bilibili
pnpm install    # 或 npm install
```

### Step 2: 初始化配置

```bash
node scripts/init.mjs
```

会在 `~/.doubao-bot/` 创建配置文件（Windows: `C:\Users\你的用户名\.doubao-bot\`）。

### Step 3: 填凭据（两种方式任选）

**方式 A：Web UI 可视化（推荐）**

```bash
node src/web.mjs
# 浏览器打开 http://localhost:3000 → 「凭据」Tab → 全部填完 → 保存
```

**方式 B：手动编辑 JSON**

打开 `~/.doubao-bot/credentials.json`：

```json
{
  "sessdata": "小号的 SESSDATA",
  "bili_jct": "小号的 bili_jct",
  "buvid3": "小号的 buvid3",
  "doubaoApiKey": "豆包 API Key",
  "doubaoEndpointId": "豆包 Endpoint ID"
}
```

打开 `~/.doubao-bot/config.json`：

```json
{
  "bili": {
    "ownerMid": "你的主账号 UID",
    "ownerName": "你的主账号昵称",
    "selfMid": "小号 UID",
    "selfName": "小号昵称"
  }
}
```

### Step 3.5: 选择 AI 品牌形象

Web UI 已启动 → 浏览器打开 `http://localhost:3000` → **侧栏顶部齿轮按钮 ⚙️** → 弹出「形象设置」面板：

1. 面板里有 **15 个品牌图标**（豆包/GPT/Claude/DeepSeek/Kimi/通义/Mistral/Gork/MiniMax/RWKV/文心/混元/元宝/小米…）
2. 点击你想要的品牌头像 → 自动保存（localStorage）
3. 建议：**初次使用先选 Doubao 或 GPT** 跑通流程，熟悉后再换其他品牌
4. 想加自己的品牌/图？看下方「🎨 如何定制分身形象」章节

### Step 4: 启动

```bash
# 开发调试
node src/follow-await.mjs    # 守护进程
node src/web.mjs             # Web UI

# 生产推荐：PM2 守护 + 开机自启
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```

### Step 5: 等新视频自动互动

守护进程每 300 秒扫关注列表，有新视频自动评论+三连+弹幕。去 Web UI「概览」Tab 看实时状态。

---

## 🔑 获取凭据

### 豆包 API Key

1. 访问 [火山方舟](https://console.volcengine.com/ark)
2. 创建接入点 → 选 `doubao-lite-32k`（最便宜够用）
3. 创建 API Key，保存 `api-key` 和 `endpoint-id`

### B 站 Cookie（小号）

1. 浏览器登录 B 站小号
2. F12 → Application → Cookies → `bilibili.com`
3. 复制 **SESSDATA**（必填）、**bili_jct**（必填）、**buvid3**（推荐）

---

## 🏗️ 项目结构

```
AI-for-bilibili/
├── src/                          # 核心源码
│   ├── follow-await.mjs          # 守护进程：关注列表守望 + 三连 + 抢前排 + 每日投币
│   ├── web.mjs                   # Web 控制面板（零框架 Node.js http）
│   ├── run-daily.mjs             # 每日流程调度
│   ├── scheduler.mjs             # 定时任务框架
│   ├── agent.mjs                 # 豆包 AI Agent
│   ├── doubao-client.mjs         # 豆包 API 客户端
│   ├── config.mjs                # 配置加载（自动找 ~/.doubao-bot）
│   ├── memory.mjs                # 日记/记忆管理
│   ├── run-task-direct.mjs       # 单次任务执行（带 state-check 格式输出）
│   ├── task-brief.mjs            # 任务体检简报（Cookie/成败/下次触发）
│   └── run-task.mjs              # 通用任务运行器
├── tools/
│   ├── commands/                 # 20+ 独立命令行工具
│   ├── lib/                      # 公共库（creds/config/quota/at-reply）
│   │   ├── bsk-comment.mjs       # 浏览器传输层发评（bsk 驱动 Edge）
│   │   ├── watch.mjs             # 模拟观看 / 逛收藏 / 搜二创
│   │   └── materials.mjs         # 角色二创素材库
│   ├── verify/                   # 验证工具（session/comment-exists）
│   ├── diagnostics/              # 诊断工具
│   ├── templates/                # 配置模板
│   └── bili.mjs                  # 工具注册中心
├── scripts/                      # 初始化 / 配置脚本
├── public/                       # Web UI 静态资源（原生 JS + CSS）
│   ├── app.*.js                  # 各 Tab 前端逻辑（app.brand.js 管品牌设置面板）
│   └── main.css                  # 样式
├── font/                         # 图标字体
├── ecosystem.config.cjs          # PM2 配置（cwd 用 __dirname 自动适配）
├── .gitignore                    # 已排除凭据/运行时数据/node_modules
├── package.json                  # 版本号（v0.10.10）
├── LICENSE                       # MIT
└── README.md
```

运行时数据存放在 `~/.doubao-bot/`（跨平台），与代码完全隔离，不会被 Git 提交。

---

## 🎨 如何定制 AI 分身形象

### 形象是什么？

形象 = **Web UI 侧栏显示的品牌头像** + **守护进程写评论/日记时的性格风格**。本项目内置 15 个主流品牌，一键切换。

### 在哪换？

**Web UI 侧栏顶部 ⚙️ 齿轮按钮**（形象设置）→ 面板里 15 个品牌图标 → 点哪个换哪个。设置保存在浏览器 localStorage，**每台电脑独立**。

### 想加自己的品牌/图？三步搞定

假设你想加一个叫 `mybrand` 的自定义形象：

**Step 1: 准备 PNG 图片**
- 建议尺寸 **200×200 像素**，正方形，透明背景
- 文件名用英文小写：`mybrand.png`
- 放到项目根目录的 `logo/` 文件夹下

```
logo/
├── doubao.png      （已有）
├── gpt.png         （已有）
├── ...
└── mybrand.png     ← 你新加的
```

**Step 2: 在前端注册**

打开 `public/app.brand.js`，找到 `LOGOS` 数组，加一行：

```javascript
var LOGOS = [
  // ... 已有的 15 个 ...
  { id: 'mybrand', name: '我的品牌', src: '/logo/mybrand.png' }  // ← 加这行
];
```

| 字段 | 说明 |
|------|------|
| `id` | 英文标识符，**唯一**，localStorage 保存用 |
| `name` | 显示在 Web UI 上的中文名 |
| `src` | 图片路径，走 web.mjs 的 `/logo/` 路由 |

**Step 3: 在后端注册 alias**

打开 `src/web.mjs`，找到 `LOGO_ALIAS` 对象，加一行：

```javascript
const LOGO_ALIAS = {
  // ... 已有的 ...
  'mybrand.png': 'mybrand.png'  // ← 如果文件名就是 mybrand.png
}
```

如果你的图片有中文文件名，比如 `我的品牌.png`，alias 写成：`'mybrand.png': '我的品牌.png'`。

**Step 4: 重启 web 进程 + 刷新浏览器**

改了 web.mjs 需要重启 Web 进程，前端改了 `app.brand.js` 只需 **Ctrl+Shift+R 强制刷新**。

### 想改 AI 的性格风格？

形象决定性格风格，由 AI prompt 控制。打开守护进程代码：

```
src/follow-await.mjs
  → 搜索 "brand" 或 "形象"
  → 找到根据形象 id 选择不同 prompt 的逻辑
  → 修改对应品牌的风格描述词
```

### 想删/禁用某个品牌？

从 `logo/` 删掉 PNG → 从 `public/app.brand.js` 的 LOGOS 数组删掉对应行 → 刷新浏览器即可。

### 快速总结

| 你想做的 | 改哪个文件 | 具体操作 |
|---------|-----------|---------|
| 换已有的 15 个品牌 | Web UI 点齿轮按钮 | 不用改代码 |
| 加新品牌 | `logo/` 放 PNG + `public/app.brand.js` 加一行 + `src/web.mjs` 加 alias | 上面三步 |
| 换品牌头像（不换名字） | 替换 `logo/品牌id.png` 同名覆盖 | 刷新浏览器 |
| 改性格风格 | `src/follow-await.mjs` 改 prompt 里的风格词 | 重启 follow-await 进程 |
| 删品牌 | 删 `logo/` PNG + 删 `app.brand.js` 里的那行 | 刷新浏览器 |

---

## 📚 v0.10.10 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| ⏭️ 页面 hidden 不硬试 | bsk-comment.mjs / follow-await.mjs | hidden 时快速跳过（不硬看 60 秒/不反复重试 8 轮）；hidden 跳过不占 10 分钟槽位，3 分钟后重试；发布前 hidden 则放弃发布 |

## 📚 v0.10.9 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 🔇 模拟播放强制静音 | bsk-comment.mjs | 开页即 muted+volume=0，并挂 250ms 定时器兜底；播放/恢复时持续强制静音，不影响主人用电脑 |

## 📚 v0.10.8 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| ⏱️ 评论节奏可配置 | follow-await.mjs | `commentIntervalMin`（10 分钟/条）+ `commentStartDate`（2026-12-29 起），到点即醒对齐节奏 |
| 🎯 全面出击多关键词 | follow-await.mjs / watch.mjs | 37 个泛兴趣关键词轮换，按发布时间搜第 2~3 页，优先 8 分钟内短视频；避开抢首评与旧视频 |
| 🚫 敏感话题过滤 | follow-await.mjs | 标题/UP 名命中政治、军事、国际、灾难、医疗、金融、宗教、性别对立、擦边/带货/广告直接跳过 |
| 🗣️ 评论语气轮换 | follow-await.mjs | AI 短评 6 种语气随机 + 禁止敏感话题，保持「先看视频再评论」浏览器模拟手动 |

## 📚 v0.10.7 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 💬 主人 @ 回复走浏览器 | bsk-comment.mjs / comment-browser.mjs / web.mjs | API 直发子回复被影子屏蔽（state=17）且核验空等 165s；改为 bsk 驱动 Edge 点目标评论「回复」→ 填文案 → 发布，匿名核验公开，约 36s 完成 |
| 🕵️ 判重改匿名视角 | web.mjs | `checkAlreadyReplied` 不带 Cookie，只认公开可见回复，不再把影子回复误记为已回复；root 优先 `root_id` |
| 🔧 修复 bvid 返回 `{}` | web.mjs | `/api/at-me` 中 `extractBv` 补 `await` |
| 🪟 SYSTEM 下浏览器离线 | bsk-comment.mjs | `runBsk` 显式传 `BSK_HOME` 指向真实用户 `.bsk`，避免 Web 服务以 SYSTEM 运行时误报 `browser-offline` |

## 📚 v0.10.6 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 📝 模拟跑不写日记 | web.mjs | dry-run 未点发布，不再写入评论记录/统计，避免误显示「已发送·未验证」 |
| ✅ 真发成功回写公开可见 | web.mjs | 浏览器真发成功记录 `verifiedState:0` + `rpid`，日记显示「✓ 公开可见」；exit 12 记录 `skipped` 显示「⏭️ 已跳过」 |

## 📚 v0.10.5 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 🧪 风控测试改走浏览器 | comment-browser.mjs / web.mjs | 「评论风控测试」与日常发评同一路径：bsk 驱动 Edge 模拟手动点击发布，匿名核验公开性 |
| 🏷️ 面板文案对齐 | index.html / app.tasks.js | 模拟跑=开页激活评论框填文案不发布；真发=浏览器点击发布；结果区分公开/风控/浏览器不可用 |

## 📚 v0.10.4 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 🪟 最小化 Edge 自动恢复 | bsk-comment.mjs | 激活窗口前先恢复所有最小化的 Edge 窗口，解决页面 hidden 导致视频不播/评论框不加载 |
| ⏱️ 播放卡死提前放弃 | bsk-comment.mjs | 60s 仍停在 0s 不再空等 20 分钟；超时时长显示修正 |
| 🏷️ 跳过不再标失败 | app.core.js / web.mjs / app.report.js | exit 12 显示灰色「⏭️ 已跳过」，摘要带上离线原因 |

## 📚 v0.10.3 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 🔁 发评核验轮询等待 | bsk-comment.mjs | 刚发布时公开列表刷新有延迟，轮询约 60s 再判定，避免一次没查到就误判 shadow |
| 🕵️ 延迟复核 + 自动更正 | follow-await.mjs | 1 分钟内~3 小时按 rpid 周期复核；确认可见后回写日记为成功，并撤销误判的熔断/装饰型冷却 |
| 🟢 复核徽章优先 | app.core.js / web.mjs / app.report.js | 复核可见显示绿色「✓ 复核可见」，优先于发送时初判的红标 |

## 📚 v0.10.2 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 🏷️ 修复「已发送·未验证」误标 | bsk-comment.mjs / follow-await.mjs / web.mjs | 浏览器核验输出 `visible/shadow/unknown`，统一由 `parseVerifiedState()` 映射为数字状态，公开评论正确显示「✓ 公开可见」 |
| 📝 补全最终记录 | follow-await.mjs | 专栏评论、主人视频补评补写 `verifiedState` / `rpid` / `fakeSuccess` |
| 🧹 意图记录不再显示「待验证」 | app.core.js / web.mjs | `phase:'intent'` 隐藏状态徽章；日记接口透传 phase，统计与动作列表不计入意图记录 |
| 🔗 专栏链接兼容 | web.mjs | 评论动作链接识别 `cv` 号，指向专栏页而非视频页 |

## 📚 v0.10.1 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 🪟 评论框找不到修复 | bsk-comment.mjs | 页面 hidden 时评论区不加载；改为标题匹配→最大窗口兜底选窗，激活后轮询 8s |
| 🔄 tab select 后重新 sync | bsk-comment.mjs | 切标签会重置控制上下文，不 sync 就 evaluate 必报 context 失效 |
| 🩹 页面中途变 hidden | bsk-comment.mjs | 找评论框的 8 次重试里自动重新拉回前台，被别的窗口遮挡也能自愈 |
| 🧑‍🤝‍🧑 人工接管提示 | bsk-comment.mjs | 点击/填充/发布被人工挂起时日志明确提示，别再手动点那个窗口 |
| 🕵️ 发评进度可见 | run-task-direct.mjs | 看完视频先记一条「看完 x/y s，开始找评论框」，长视频看不出"没动静"的问题 |

## 📚 v0.10.0 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 🧛 浏览器传输层发评 | bsk-comment.mjs / follow-await.mjs / run-task-direct.mjs | bsk 驱动真实 Edge 点发评，绕开 API 影子拦截；全程无人工 |
| 🪟 页面可见性修复 | bsk-comment.mjs | 仅前置窗口无效，改为注入真实鼠标点击标题栏 + tab select，评论区才会加载 |
| 🧩 专栏四件套 | like-article / fav-article / repost-article / commentArticle | 点赞·收藏·转发·评论；收藏用 `/x/article/favorites/add`，转发用 `create/dyn` + `scene=4` |
| 🔗 主人新专栏自动互动 | follow-await.mjs | 自检同时拉 `type=article`，3 天内新专栏补 点赞→收藏→转发→评论，单轮最多 3 篇 |
| ⏱️ 评论超时自适应 | follow-await.mjs / bsk-comment.mjs | 按视频时长算观看+收尾预算（下限 420s），不再固定 330s 掐死长视频 |
| 🩺 daemon pid 自愈 | bsk-comment.mjs | pid 陈旧导致误判浏览器离线时自动回写并重试 |
| 🗂️ 素材库 | materials.mjs / app.materials.js / web.mjs | 角色二创配图库：批量/文件夹/服务器目录导入，命中角色名自动配图 |
| 📋 任务体检简报 | task-brief.mjs / web.mjs / 前端 | 每天 09:00 检查 Cookie 与任务成败，任务 Tab 可查看刷新 |
| 🔒 任务预检 + 运行锁 | scheduler.mjs | 触发前 60 分钟校验 Cookie；任务期间冻结节奏评论防串号 |
| 🧾 rpid 落盘 | scheduler.mjs / run-task-direct.mjs | exit 9 也落 rpid，事后可回查评论是否公开 |

## 📚 v0.9.7 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 🕵️ 影子拦截实锤 | at-reply.mjs / comment.mjs | 13条样本三视角对照：接口 code=0、作者视角 state=0 全是假象，匿名/第三方视角 100% 不可见 |
| 🔒 验证链路匿名化 | at-reply.mjs / comment.mjs | 发后验证不带 Cookie 查 `/x/v2/reply/main?mode=3`，3秒×3次重试，唯一可信判据 |
| 🛡️ 熔断分级 | follow-await.mjs | 假成功 exit7 立即熔断、未登录 exit8 不计数、单条被拦不再全天停摆 |
| 🔬 探针模式（新增） | follow-await.mjs | comment-probe-mode.json 开关：第三方视频每天 1 条探针探风控，主人视频补评暂停，三连/弹幕/回@照常 |
| 🚪 抢楼登录预检 | run-task-direct.mjs | 发送前查 nav，Cookie 失效 exit8 直接跳过；spawnSync 子进程规避 libuv 崩溃 |
| 🖼️ noMeme 开关 | run-task-direct.mjs / web.mjs / 前端 | 任务级纯文字发送，避免"模板+带图"风控组合，Web UI 任务编辑器可勾选 |
| 📝 番剧任务模板 | tasks.json | 凡人/罗小黑/牧神记补直达模板，0 token 直发不进待审队列 |
| 🧹 待审队列清空 | pending-replies.json | 4 条过期草稿清空并备份 |

## 📚 v0.9.6 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 🐛 Space HTML 解析修复 | follow-await.mjs | `__INITIAL_STATE__` 是 JSON 对象不是字符串，正则写错导致永远匹配不到 |
| 🐛 arc API 反爬不重试 | follow-await.mjs | catch 块直接 break 导致一次反爬就退出，改为 3 次重试 |
| 🔒 arc API 请求头增强 | follow-await.mjs | 加 sec-ch-ua / sec-fetch-* / origin，像真实浏览器 |
| 📌 coinBvid 兜底配置 | follow-await.mjs | config.json 设 `bili.coinBvid` 可固定投币目标，绕过所有反爬 |
| 🧹 清理 27 个临时脚本 | _diag-* / _space-* 等 | 一次性诊断脚本全部删除 |
| 🧹 清理 git author 脚本 | fix-authors*.ps1 / .mailmap | 重写历史后不再需要 |

## 📚 v0.9.4 更新日志

| 改动 | 文件 | 说明 |
|------|------|------|
| 🔥 每日任务独立 | follow-await.mjs | 投币/self-check/follow-sync 从 idle 提到主循环开头，**天天必跑** |
| 🛡️ 评论风控徽章 | web.mjs / app.report.js | 新发评论实时显示 🟢🟡🔴 风控状态 |
| 💬 兜底模板升级 | follow-await.mjs | 从 25 条"前排水评" → 20 条有内容的泛评 |
| 🎮 关键词模板加长 | follow-await.mjs | 游戏/新闻类模板加长防举报 |
| 📸 表情包比例修复 | at-reply.mjs / tool-executor.mjs | 只传 img_width，不传 height，B 站自动算比例 |
| 🔄 手动回复也带风控字段 | web.mjs /api/reply-at | Web UI 手动回复主人@也写 fakeSuccess |
| 🏷️ 版本号显示 | index.html | 侧栏底部显示 v0.9.x |
| 🛑 state-check 格式修复 | run-task-direct.mjs | 带图路径输出 `[state-check] state=N` 让正则能匹配 |

---

## ❓ 常见问题

### Q: 评论发了但别人看不到？
A: B 站风控"假成功"。Web UI「概览」Tab 看操作日志末尾的徽章：
- 🔴 `⚠️ 风控吞了` → 被风控/审核/举报删除，建议调大 `--interval` 或换更高等级小号
- 🟡 `⚠ 未验证` → 旧版进程，重启 `pm2 restart doubao-follow`
- 🟢 `✓ 公开可见` → 没问题

### Q: Cookie 过期了？
A: 浏览器重新登录小号，F12 复制新 Cookie，Web UI「凭据」Tab 粘贴保存即可。

### Q: 小号投币显示 0/5？
A: 旧版投币逻辑藏在 idle 分支（有新视频就不跑）。**v0.9.4 已修复**，重启 follow-await 后主循环开头必执行。

### Q: 换电脑怎么迁移？
A: 复制代码（不含 `~/.doubao-bot/`）→ `node scripts/init.mjs` → Web UI「凭据」Tab 重新填。

### Q: 可以同时开多个小号吗？
A: 可以。Web UI「凭据」Tab 配置多组账号，系统自动轮询。

### Q: 豆包 API Key 没钱了？
A: 火山方舟控制台充值，doubao-lite-32k 每百万 tokens ≈ 0.3 元，**一个月 ≈ 0.33 元**。

---

## ⚠️ 安全注意事项

1. **凭据绝不进 Git** — `.gitignore` 已排除 `credentials.json` 和所有运行时数据
2. **小号身份保护** — 评论里 @主账号就行，别在公开场合暴露小号身份
3. **频率控制** — 账号等级低时建议调大轮询间隔 `node src/follow-await.mjs --interval 600`
4. **风控预警** — Web UI 出现 🔴 徽章 → 建议暂停半小时再试
5. **Cookie 过期** — 3-7 天重新粘贴一次
6. **后果自担** — 本项目用**你自己的账号**，不要用于违反 B 站协议的行为

---

## 🛠️ 技术栈

| 组件 | 技术 | 说明 |
|------|------|------|
| 运行时 | Node.js >= 18 | 纯 ES Module，无 TS 编译 |
| HTTP | 原生 fetch | 零依赖 |
| AI | 火山方舟 OpenAI 兼容 | doubao-lite-32k |
| B 站 API | 非官方公开端点 | 来自社区整理 |
| 调度 | `for(;;) + setTimeout` | 简单够用 |
| 持久化 | JSON 文件 | node:fs 直接读写 |
| Web UI | Node.js http 模块 | 零框架 |
| PM2 | 进程守护 | 可选 |

---

## 📜 许可证

MIT License — 见 `LICENSE` 文件。

本项目与 B 站、豆包官方均无隶属关系。