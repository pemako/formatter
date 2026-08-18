/**
 * 量「全部展开 / 全部折叠」在各档位的代价。
 *
 * 这两个操作曾经是最容易卡死的地方：expandAll 每轮都 querySelectorAll 整个
 * 容器，是平方级；collapseAll 只给几万个节点加 class，DOM 全留着。
 * 这个脚本用来确认它们现在是有界的。
 *
 *   node tree-perf.js test-2mb.json test-10mb.json
 *
 * 测试数据放在 ~/Desktop/formatter-test-data/，需要 jsdom。
 */
const { JSDOM } = require('jsdom')
const fs = require('fs')
const os = require('os')

const dom = new JSDOM('<div id="t"></div>', {
  url: 'http://localhost/',
  runScripts: 'dangerously',
})
const w = dom.window
w.Element.prototype.scrollIntoView = function () {}

for (const f of ['parser.js', 'formatter.js', 'tree.js']) {
  const s = w.document.createElement('script')
  s.textContent = fs.readFileSync(f, 'utf8')
  w.document.body.appendChild(s)
}

const files = process.argv.slice(2)
const dir = os.homedir() + '/Desktop/formatter-test-data/'

for (const name of files) {
  const json = fs.readFileSync(dir + name, 'utf8')
  const node = w.JsonParser.parse(json).value
  const st = w.JsonFormatter.stats(node)

  const box = w.document.getElementById('t')
  box.innerHTML = ''
  const v = new w.JsonTree.TreeView(box, {})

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
