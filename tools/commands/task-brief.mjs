// 任务状况检查 + 事后简报
// 用法：
//   node tools/commands/task-brief.mjs            # 人可读简报
//   node tools/commands/task-brief.mjs --json     # JSON（给程序/agent 用）
//   node tools/commands/task-brief.mjs --write    # 同时写到 数据目录/reports/task-brief-YYYY-MM-DD.md
import { buildTaskBrief, renderMarkdown, writeBriefReport } from '../../src/task-brief.mjs'

const asJson = process.argv.includes('--json')
const write = process.argv.includes('--write')

const brief = buildTaskBrief()

if (asJson) console.log(JSON.stringify(brief, null, 2))
else console.log(renderMarkdown(brief))

if (write) {
  const p = writeBriefReport(brief)
  if (p) console.log(`\n📄 已写入: ${p}`)
  else console.error('\n⚠️ 简报写入失败（数据目录不可写）')
}
