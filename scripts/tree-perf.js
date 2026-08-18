/**
 * 量「全部展开 / 全部折叠」在各档位的代价。
 *
 * 这两个操作曾经是最容易卡死的地方：expandAll 每轮都 querySelectorAll 整个
 * 容器，是平方级；collapseAll 只给几万个节点加 class，DOM 全留着。
 * 这个脚本用来确认它们现在是有界的。
 *
 *   node scripts/tree-perf.js test-2mb.json test-10mb.json
 *   node scripts/tree-perf.js --dir /tmp/data test-2mb.json
 *   node scripts/tree-perf.js /abs/path/to/some.json
 *
 * 文件名可以是相对于数据目录的名字，也可以是绝对路径。
 * 数据目录优先级：--dir 参数 > FORMATTER_TEST_DATA 环境变量 > ./test-data
 * 需要 jsdom。
 */
import { JSDOM } from 'jsdom'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from '../src/lib/parser.js'
import { stats } from '../src/lib/formatter.js'
import { TreeView } from '../src/lib/tree.js'

// tree.js 直接用全局的 document，所以把 jsdom 的挂上去
const dom = new JSDOM('<div id="t"></div>', { url: 'http://localhost/' })
const w = dom.window
w.Element.prototype.scrollIntoView = function () {}
globalThis.document = w.document
globalThis.window = w

/* ── 命令行 ──────────────────────────────────────────── */

const argv = process.argv.slice(2)
let dir = process.env.FORMATTER_TEST_DATA || 'test-data'
const files = []

for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--dir' || argv[i] === '-d') {
    dir = argv[++i]
    if (!dir) {
      console.error('--dir 后面要跟目录路径')
      process.exit(1)
    }
    continue
  }
  files.push(argv[i])
}

if (!files.length) {
  console.error(
    '用法：node scripts/tree-perf.js [--dir <目录>] <文件> [<文件> ...]\n' +
      '例：  node scripts/tree-perf.js test-2mb.json test-10mb.json',
  )
  process.exit(1)
}

for (const name of files) {
  // 绝对路径直接用，否则当成数据目录下的文件名
  const file = path.isAbsolute(name) ? name : path.join(path.resolve(dir), name)
  if (!fs.existsSync(file)) {
    console.error(`找不到文件：${file}`)
    process.exit(1)
  }
  const json = fs.readFileSync(file, 'utf8')
  const node = parse(json).value
  const st = stats(node)

  const box = w.document.getElementById('t')
  box.innerHTML = ''
  const v = new TreeView(box, {})

  const count = () => box.querySelectorAll('.node').length
  const time = (fn) => {
    const a = Date.now()
    fn()
    return Date.now() - a
  }

  console.log(
    `\n■ ${name}  ${(json.length / 1048576).toFixed(1)} MB  键 ${st.keys.toLocaleString()}`,
  )
  console.log(
    `  初次渲染    ${String(time(() => v.render(node))).padStart(6)} ms   DOM ${count()}`,
  )

  let res
  const expandMs = time(() => {
    res = v.expandAll()
  })
  console.log(
    `  全部展开    ${String(expandMs).padStart(6)} ms   DOM ${count().toLocaleString()}` +
      `  展开分支 ${res.expanded}${res.truncated ? ' (已截断)' : ''}`,
  )

  const collapseMs = time(() => v.collapseAll())
  console.log(
    `  全部折叠    ${String(collapseMs).padStart(6)} ms   （DOM 仍是 ${count().toLocaleString()}，只是加了 class）`,
  )
}
