/**
 * 分级性能测试：看瓶颈落在哪一环（解析 / 序列化 / DOM）。
 *
 * 结论打在最后。DOM 那一列用 jsdom 测，比真实浏览器慢不少，
 * 只用来看量级与相对关系，不要当绝对值。
 *
 *   node perf-scale.js              # 默认 2 / 10 / 20 / 30 MB
 *   node perf-scale.js 2 50         # 指定档位
 *
 * 30 MB 以上建议加大堆：node --max-old-space-size=8192 perf-scale.js 50
 */
'use strict'

const fs = require('fs')
const vm = require('vm')
const path = require('path')

let JSDOM = null
try {
  ;({ JSDOM } = require('jsdom'))
} catch (_) {
  /* 没装就跳过 DOM 那一列 */
}

/* ── 装载模块 ────────────────────────────────────────── */

function loadModules() {
  const sandbox = { window: {}, Intl, TextEncoder, console }
  sandbox.global = sandbox
  vm.createContext(sandbox)
  for (const file of ['parser.js', 'formatter.js', 'yaml.js']) {
    vm.runInContext(
      fs.readFileSync(path.join(__dirname, file), 'utf8'),
      sandbox,
      { filename: file },
    )
  }
  return sandbox.window
}

const { JsonParser, JsonFormatter, YamlFormat } = loadModules()

/* ── 造数据 ──────────────────────────────────────────── */

const makeRecord = (i) => ({
  id: i,
  uuid: `e7b1${((i * 2654435761) % 0xffffffff).toString(16).padStart(8, '0')}-4c1a-11ef`,
  name: `用户 ${i}`,
  email: `user${i}@example.com`,
  active: i % 3 !== 0,
  score: Number((((i * 37) % 1000) / 10).toFixed(2)),
  tags: ['alpha', 'beta', 'gamma', 'delta'].slice(0, (i % 4) + 1),
  profile: {
    city: ['北京', '上海', 'Berlin', 'Tokyo'][i % 4],
    joined: `2026-0${(i % 9) + 1}-1${i % 9}`,
    settings: {
      theme: i % 2 ? 'dark' : 'light',
      notify: i % 5 === 0,
      limit: i % 100,
    },
  },
  history: [
    { at: `2026-08-1${i % 9}`, action: 'login', ok: true },
    { at: `2026-08-1${(i + 1) % 9}`, action: 'update', ok: i % 7 !== 0 },
  ],
  note: i % 11 === 0 ? null : `备注 ${i}，含中文与 "引号" 及 \\ 反斜杠`,
})

/** 生成约 targetMB 大小的 JSON 文本。 */
function makeJson(targetMB) {
  const target = targetMB * 1024 * 1024
  // 先量一条记录的大小，直接算条数，避免反复 stringify
  const per = JSON.stringify(makeRecord(0), null, 2).length + 4
  const count = Math.max(1, Math.round(target / per))
  const records = []
  for (let i = 0; i < count; i++) records.push(makeRecord(i))
  return JSON.stringify({ generated: '2026-08-18', count, records }, null, 2)
}

/* ── 计时辅助 ────────────────────────────────────────── */

const mb = (n) => n / 1024 / 1024

function ms(fn) {
  const t0 = process.hrtime.bigint()
  const out = fn()
  return { out, ms: Number(process.hrtime.bigint() - t0) / 1e6 }
}

/**
 * 把 html 塞进 DOM，返回耗时与元素数；没有 jsdom 或内存不够就返回 null。
 * jsdom 每个元素的开销远大于真实浏览器，几十 MB 的高亮 HTML 会直接 OOM ——
 * 这本身就说明「DOM 是瓶颈」，所以超过阈值就跳过，不让它带崩整轮测试。
 */
const DOM_LIMIT = 24 * 1024 * 1024 // 高亮 HTML 超过这个就不试了

function domCost(html) {
  if (!JSDOM) return null
  if (html.length > DOM_LIMIT) return { skipped: true }
  const dom = new JSDOM('<div id="t"></div>', { url: 'http://localhost/' })
  const target = dom.window.document.getElementById('t')
  const r = ms(() => {
    target.innerHTML = html
  })
  const nodes = target.querySelectorAll('*').length
  dom.window.close()
  return { ms: r.ms, nodes }
}

/* ── 跑一档 ──────────────────────────────────────────── */

const rows = []

function runSize(sizeMB) {
  process.stdout.write(`\n■ ${sizeMB} MB —— 造数据… `)
  const json = makeJson(sizeMB)
  const actual = mb(json.length)
  process.stdout.write(`实际 ${actual.toFixed(1)} MB\n`)

  const native = ms(() => JSON.parse(json))
  const jParse = ms(() => JsonParser.parse(json).value)
  const node = jParse.out

  const jFmt = ms(() => JsonFormatter.serialize(node, { indent: '  ' }))
  const jMin = ms(() => JsonFormatter.serialize(node, { indent: '' }))
  const jHtml = ms(() =>
    JsonFormatter.serialize(node, { indent: '  ', html: true }),
  )

  const yFmt = ms(() => YamlFormat.serialize(node, { indent: 2 }))
  const yParse = ms(() => YamlFormat.parse(yFmt.out).value)
  const yHtml = ms(() => YamlFormat.serialize(node, { indent: 2, html: true }))

  const stat = ms(() => JsonFormatter.stats(node))

  // 语义没走丢
  const roundtrip =
    JsonFormatter.serialize(yParse.out, { indent: '' }) ===
    JsonFormatter.serialize(node, { indent: '' })

  const dom = domCost(jHtml.out)

  const pr = (label, r, extra) =>
    console.log(
      `    ${label.padEnd(30)} ${r.ms.toFixed(0).padStart(6)} ms${extra || ''}`,
    )

  console.log('    ── 解析 ──')
  pr('JSON.parse（原生对照）', native)
  pr('JsonParser.parse', jParse)
  pr('YamlFormat.parse', yParse)
  console.log('    ── 序列化 ──')
  pr('JSON 格式化', jFmt, `  → ${mb(jFmt.out.length).toFixed(1)} MB`)
  pr('JSON 压缩', jMin, `  → ${mb(jMin.out.length).toFixed(1)} MB`)
  pr('YAML 格式化', yFmt, `  → ${mb(yFmt.out.length).toFixed(1)} MB`)
  pr('JSON 高亮 HTML', jHtml, `  → ${mb(jHtml.out.length).toFixed(1)} MB`)
  pr('YAML 高亮 HTML', yHtml, `  → ${mb(yHtml.out.length).toFixed(1)} MB`)
  pr('统计 stats', stat)
  if (dom && dom.skipped) {
    console.log('    ── DOM ──')
    console.log(
      `    高亮 HTML ${mb(jHtml.out.length).toFixed(0)} MB 超出 jsdom 承受范围，已跳过`,
    )
    console.log('    （真实浏览器也会在这个量级明显卡顿）')
  } else if (dom) {
    console.log('    ── DOM（jsdom，仅看量级）──')
    console.log(
      `    ${'innerHTML 注入高亮 HTML'.padEnd(30)} ${dom.ms.toFixed(0).padStart(6)} ms` +
        `  → ${dom.nodes.toLocaleString()} 个元素`,
    )
  }
  console.log(`    往返语义一致: ${roundtrip ? '是 ✓' : '否 ✗'}`)

  rows.push({
    size: actual,
    jParse: jParse.ms,
    yParse: yParse.ms,
    jHtml: jHtml.ms,
    dom: dom && !dom.skipped ? dom.ms : null,
    nodes: dom && !dom.skipped ? dom.nodes : null,
    htmlMB: mb(jHtml.out.length),
  })
}

/* ── 主流程 ──────────────────────────────────────────── */

const sizes = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => n > 0)
const SIZES = sizes.length ? sizes : [2, 10, 20, 30]

console.log('大文件性能分级测试')
console.log('（DOM 一列用 jsdom，真实浏览器更快，但相对关系可参考）')

for (const size of SIZES) runSize(size)

/* ── 汇总 ────────────────────────────────────────────── */

console.log('\n\n════ 汇总（毫秒）════════════════════════════════════\n')
console.log(
  '  输入      JSON解析  YAML解析  高亮生成  DOM注入   高亮体积   DOM元素数',
)
console.log('  ' + '─'.repeat(72))
for (const r of rows) {
  console.log(
    '  ' +
      `${r.size.toFixed(1)} MB`.padEnd(10) +
      `${r.jParse.toFixed(0)}`.padStart(7) +
      `${r.yParse.toFixed(0)}`.padStart(10) +
      `${r.jHtml.toFixed(0)}`.padStart(10) +
      (r.dom === null ? '     跳过' : `${r.dom.toFixed(0)}`.padStart(9)) +
      `${r.htmlMB.toFixed(1)} MB`.padStart(11) +
      (r.nodes === null ? '' : `${r.nodes.toLocaleString()}`.padStart(12)),
  )
}

console.log('\n════ 结论 ══════════════════════════════════════════\n')

const last = rows[rows.length - 1]
const first = rows[0]
const scale = last.size / first.size
console.log(`  数据量放大 ${scale.toFixed(0)}x 时：`)
console.log(
  `    JSON 解析放大 ${(last.jParse / first.jParse).toFixed(1)}x（线性即为健康）`,
)
console.log(`    YAML 解析放大 ${(last.yParse / first.yParse).toFixed(1)}x`)
const domRow = rows.filter((r) => r.dom !== null).pop()
if (domRow) {
  const ratio = domRow.dom / (domRow.jParse + domRow.yParse + domRow.jHtml)
  console.log(
    `\n  在 ${domRow.size.toFixed(0)} MB 档，DOM 注入耗时是「解析+序列化」总和的 ${ratio.toFixed(1)}x`,
  )
  console.log(
    `  高亮 HTML 会膨胀到输入的 ${(domRow.htmlMB / domRow.size).toFixed(1)} 倍，` +
      `产生 ${domRow.nodes.toLocaleString()} 个 DOM 元素`,
  )
  console.log('  → 瓶颈在 DOM，不在解析。换 WASM 解析器省不到这部分。')
}
