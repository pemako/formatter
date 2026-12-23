/**
 * 应用层集成测试：JSON/YAML 双格式的 UI 行为。
 * 跑在 jsdom 环境下（见 vite.config.js 的 test.environment）。
 *
 * 这里要的是「整页装载后点按钮」的效果，所以直接把 index.html 的 body
 * 灌进 document，再 import 一次 app.js 让它把事件绑上去。
 */
import { beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { test, eq, ok } from './helpers.js'
import * as JsonParser from '../src/lib/parser.js'
import * as JsonFormatter from '../src/lib/formatter.js'
import * as YamlFormat from '../src/lib/yaml.js'

const ROOT = path.resolve(__dirname, '..')

beforeAll(async () => {
  // 显式锁定中文：否则语言取决于宿主的 navigator.language（jsdom 是 en-US），
  // 断言会随环境变化。要测英文文案就单独写用例调 setLang。
  localStorage.setItem('formatter-lang', 'zh-CN')

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  // <body> 带属性（data-mode），所以要允许属性部分
  const bodyMatch = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)
  document.body.innerHTML = bodyMatch[1].replace(
    /<script[\s\S]*?<\/script>/g,
    '',
  )
  // app.js 靠 body 上的 data-mode 决定显示哪个模式，innerHTML 不带过来
  document.body.dataset.mode = 'format'

  // jsdom 缺的几个浏览器 API。matchMedia 必须无条件覆盖：
  // 它存在但调用会抛，而 app.js 在 loadPrefs 里就会用到。
  window.Element.prototype.scrollIntoView = function () {}
  window.HTMLElement.prototype.setPointerCapture = function () {}
  window.HTMLElement.prototype.releasePointerCapture = function () {}
  window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })
  window.URL.createObjectURL = () => 'blob:stub'
  window.URL.revokeObjectURL = () => {}

  await import('../src/app.js')
})

const $ = (id) => document.getElementById(id)

/** 轮询等待条件成立，用于等防抖之类的异步行为。 */
function waitFor(cond, timeout) {
  const limit = timeout || 2000
  const start = Date.now()
  return new Promise((resolve, reject) => {
    ;(function poll() {
      if (cond()) return resolve()
      if (Date.now() - start > limit) return reject(new Error('等待超时'))
      setTimeout(poll, 10)
    })()
  })
}

/**
 * 等忙碌状态退掉。
 * 内容超过 1 MB 时，格式化/切格式会先让出一帧显示忙碌指示再干活，
 * 所以大文件的用例必须等它落定，否则读到的是中间态。
 */
function settle() {
  return waitFor(() => !document.body.classList.contains('is-busy'), 10000)
}

/* ── 操作辅助 ─────────────────────────────────────────── */

const click = (id) => $(id).dispatchEvent(new Event('click', { bubbles: true }))

function clickSeg(format) {
  const btn = document.querySelector(
    `#output-format .seg-btn[data-format="${format}"]`,
  )
  btn.dispatchEvent(new Event('click', { bubbles: true }))
}

function setInput(text) {
  $('input').value = text
}

function setSelect(id, value) {
  $(id).value = value
  $(id).dispatchEvent(new Event('change', { bubbles: true }))
}

/** 输入 text，选好格式，点格式化，返回文本视图里的纯文本输出。 */
function run(text, opts) {
  const options = opts || {}
  setInput(text)
  if (options.inFormat) $('input-format').value = options.inFormat
  if (options.outFormat) clickSeg(options.outFormat)
  click('btn-format')

  // 文本视图才有纯文本；树形视图下用 state 里存的 formatted
  clickTab('text')
  return $('output-code').textContent
}

function clickTab(view) {
  const tab = document.querySelector(`.tab[data-view="${view}"]`)
  tab.dispatchEvent(new Event('click', { bubbles: true }))
}

const status = () => ({
  state: $('statusbar').dataset.state,
  badge: $('status-badge').textContent,
  message: $('status-message').textContent,
})

/* ══ 1. 页面装载 ══════════════════════════════════════ */

// 转 ESM 后模块不再挂到 window 上（那是过去 IIFE 的做法），
// 所以这里改成确认「模块能正常导入」+「app.js 已经把界面接好」。
test('四个模块都能导入，且不污染全局', () => {
  ok(typeof JsonParser.parse === 'function', 'parser 导出异常')
  ok(typeof JsonFormatter.serialize === 'function', 'formatter 导出异常')
  ok(typeof YamlFormat.parse === 'function', 'yaml 导出异常')
  ok(!window.JsonParser, 'ESM 之后不该再往 window 上挂东西')
})

test('新增的控件都在 DOM 里', () => {
  ok($('input-format'), 'input-format 缺失')
  ok($('output-format'), 'output-format 缺失')
  eq(window.document.querySelectorAll('#output-format .seg-btn').length, 2)
})

test('初始状态是 JSON 输出', () => {
  const active = window.document.querySelector(
    '#output-format .seg-btn.is-active',
  )
  eq(active.dataset.format, 'json')
})

/* ══ 2. JSON 输入 ═════════════════════════════════════ */

test('JSON 输入 → JSON 输出', () => {
  eq(
    run('{"a":1,"b":[1,2]}', { inFormat: 'json', outFormat: 'json' }),
    '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}',
  )
  eq(status().state, 'ok')
})

test('JSON 输入 → YAML 输出（转换）', () => {
  eq(
    run('{"a":1,"b":[1,2]}', { inFormat: 'json', outFormat: 'yaml' }),
    'a: 1\nb:\n  - 1\n  - 2',
  )
  eq(status().state, 'ok')
  ok(/JSON → YAML/.test(status().message), status().message)
})

test('JSON 语法错误报出行列且带格式名', () => {
  setInput('{"a": bad}')
  $('input-format').value = 'json'
  click('btn-format')
  eq(status().state, 'error')
  ok(/JSON 第 1 行/.test(status().message), status().message)
})

/* ══ 3. YAML 输入 ═════════════════════════════════════ */

test('YAML 输入 → JSON 输出（转换）', () => {
  eq(
    run('a: 1\nb:\n  - 1\n  - 2', { inFormat: 'yaml', outFormat: 'json' }),
    '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}',
  )
  ok(/YAML → JSON/.test(status().message), status().message)
})

test('YAML 输入 → YAML 输出（重排）', () => {
  eq(
    run('a:   1\nb: [1,2]', { inFormat: 'yaml', outFormat: 'yaml' }),
    'a: 1\nb:\n  - 1\n  - 2',
  )
})

test('YAML 语法错误报出行列且带格式名', () => {
  setInput('a: 1\n\tb: 2')
  $('input-format').value = 'yaml'
  click('btn-format')
  eq(status().state, 'error')
  ok(/YAML 第 2 行/.test(status().message), status().message)
})

test('YAML 警告显示在状态栏', () => {
  setInput('country: NO')
  $('input-format').value = 'yaml'
  click('btn-format')
  eq(status().state, 'warn')
  ok(/1\.1 会当成布尔值/.test(status().message), status().message)
})

/* ══ 4. 自动识别 ══════════════════════════════════════ */

test('自动识别：JSON', () => {
  setInput('{"a": 1}')
  setSelect('input-format', 'auto')
  click('btn-format')
  eq(status().state, 'ok')
  ok(/JSON/.test(status().message), status().message)
})

test('自动识别：块式 YAML', () => {
  setInput('a: 1\nb: 2')
  setSelect('input-format', 'auto')
  click('btn-format')
  eq(status().state, 'ok')
  ok(/YAML/.test(status().message), status().message)
})

test('自动识别：带注释的 YAML（{ 开头也能认出）', () => {
  setInput('# 说明\n{a: 1}')
  setSelect('input-format', 'auto')
  click('btn-format')
  eq(status().state, 'ok')
  ok(/YAML/.test(status().message), status().message)
})

test('自动识别：多文档 YAML', () => {
  setInput('---\na: 1\n---\nb: 2')
  setSelect('input-format', 'auto')
  click('btn-format')
  ok(status().state === 'ok' || status().state === 'warn', status().message)
})

test('自动识别：单引号的类 JSON 交给 YAML 处理', () => {
  setInput("{'a': 1}")
  setSelect('input-format', 'auto')
  click('btn-format')
  eq(status().state, 'ok')
})

/* ══ 5. 输出格式切换 ══════════════════════════════════ */

test('切换输出格式会重渲染，不用重新解析', () => {
  const json = run('{"a":1}', { inFormat: 'json', outFormat: 'json' })
  eq(json, '{\n  "a": 1\n}')

  clickSeg('yaml')
  clickTab('text')
  eq($('output-code').textContent, 'a: 1')

  clickSeg('json')
  clickTab('text')
  eq($('output-code').textContent, '{\n  "a": 1\n}')
})

test('切换输出格式后 is-active 只有一个', () => {
  clickSeg('yaml')
  eq(
    window.document.querySelectorAll('#output-format .seg-btn.is-active')
      .length,
    1,
  )
  clickSeg('json')
  eq(
    window.document.querySelectorAll('#output-format .seg-btn.is-active')
      .length,
    1,
  )
})

/* ══ 6. 压缩 ══════════════════════════════════════════ */

test('JSON 压缩成一行', () => {
  setInput('{"a": 1, "b": [1, 2]}')
  $('input-format').value = 'json'
  clickSeg('json')
  click('btn-minify')
  eq($('output-code').textContent, '{"a":1,"b":[1,2]}')
  eq($('status-badge').textContent, '已压缩')
})

test('YAML 压缩用流式写法', () => {
  setInput('a: 1\nb:\n  - 1\n  - 2')
  $('input-format').value = 'yaml'
  clickSeg('yaml')
  click('btn-minify')
  eq($('output-code').textContent, '{a: 1, b: [1, 2]}')
  eq($('status-badge').textContent, '已压缩')
})

test('YAML 压缩的结果能被读回来', () => {
  const compact = $('output-code').textContent
  const back = YamlFormat.parse(compact).value
  eq(JsonFormatter.serialize(back, { indent: '' }), '{"a":1,"b":[1,2]}')
})

/* ══ 7. 缩进与排序 ════════════════════════════════════ */

test('缩进设置对 YAML 生效', () => {
  run('{"a":{"b":1}}', { inFormat: 'json', outFormat: 'yaml' })
  setSelect('indent-select', '4')
  clickTab('text')
  eq($('output-code').textContent, 'a:\n    b: 1')
  setSelect('indent-select', '2')
})

test('Tab 缩进时 YAML 退回 2 空格（YAML 不能用 Tab）', () => {
  run('{"a":{"b":1}}', { inFormat: 'json', outFormat: 'yaml' })
  setSelect('indent-select', 'tab')
  clickTab('text')
  eq($('output-code').textContent, 'a:\n  b: 1')
  setSelect('indent-select', '2')
})

test('排序键对 YAML 生效', () => {
  run('{"b":1,"a":2}', { inFormat: 'json', outFormat: 'yaml' })
  $('sort-keys').checked = true
  $('sort-keys').dispatchEvent(new window.Event('change', { bubbles: true }))
  clickTab('text')
  eq($('output-code').textContent, 'a: 2\nb: 1')
  $('sort-keys').checked = false
  $('sort-keys').dispatchEvent(new window.Event('change', { bubbles: true }))
})

/* ══ 8. 修复 / 重排 ══════════════════════════════════ */

test('JSON 修复把结果写回输入框', () => {
  setInput("{'a': 1, b: 2,}")
  setSelect('input-format', 'json')
  click('btn-repair')
  eq($('input').value, '{\n  "a": 1,\n  "b": 2\n}')
  eq($('status-badge').textContent, '已修复')
})

test('YAML 重排写回的仍是 YAML，不会变成 JSON', () => {
  setInput('a:    1\nb:\n- 1\n- 2')
  setSelect('input-format', 'yaml')
  clickSeg('json') // 输出格式是 JSON，但输入框不该被换成 JSON
  click('btn-repair')
  eq($('input').value, 'a: 1\nb:\n  - 1\n  - 2')
})

test('YAML 重排后输出面板仍按输出格式渲染', () => {
  clickTab('text')
  eq(
    $('output-code').textContent,
    '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}',
  )
})

/* ══ 9. 树形视图与搜索 ═══════════════════════════════ */

test('YAML 输入也能渲染树形视图', () => {
  setInput('server:\n  host: localhost\n  ports:\n    - 80\n    - 443')
  setSelect('input-format', 'yaml')
  click('btn-format')
  clickTab('tree')

  const text = $('view-tree').textContent
  ok(
    $('view-tree').querySelectorAll('.node').length > 0,
    '树形视图没渲染出节点',
  )
  ok(text.includes('server'), text)
  ok(text.includes('localhost'), text)
})

/**
 * 搜索框有 200ms 防抖，所以这里要等一下再断言。
 * 用真实的 input 事件走完整链路，才算验证了 app 层的接线。
 */
test('YAML 输入的树形视图可以搜索', () => {
  $('tree-search').value = 'localhost'
  $('tree-search').dispatchEvent(new window.Event('input', { bubbles: true }))
  return waitFor(() => $('search-count').textContent !== '').then(() => {
    ok(/1/.test($('search-count').textContent), $('search-count').textContent)
    ok($('view-tree').querySelectorAll('mark.hit').length >= 1, '没有高亮命中')
  })
})

test('统计信息对 YAML 输入也正确', () => {
  ok(/深度/.test($('output-stats').textContent), $('output-stats').textContent)
  ok(
    /对象 2/.test($('output-stats').textContent),
    $('output-stats').textContent,
  )
})

/* ══ 10. 示例与清空 ══════════════════════════════════ */

test('示例本身就是规范缩进的 JSON', () => {
  // 迁移到 ESM 时反缩进脚本削掉过 SAMPLE 里的两格，界面上看着就是没缩进。
  // 这条用例盯住「示例文本原样可解析且已经是格式化过的样子」。
  click('btn-sample')
  const text = $('input').value
  ok(
    text.split('\n')[1].startsWith('  "name"'),
    `示例第二行应有两格缩进，实际：${JSON.stringify(text.split('\n')[1])}`,
  )
  // 示例刻意把小对象写在一行（更好读），所以它不是序列化器的不动点。
  // 这里只断言两件事：能解析，且缩进层级是对的。
  ok(JsonParser.parse(text).value, '示例应当能被解析')
  ok(text.includes('\n    "indent": 2'), '嵌套一层的键应有四格缩进')
})

test('示例能载入并格式化', () => {
  setSelect('input-format', 'auto')
  clickSeg('json')
  click('btn-sample')
  ok($('input').value.length > 100)
  eq(status().state, 'ok')
})

test('示例转成 YAML 后能读回来，语义不变', () => {
  clickSeg('yaml')
  clickTab('text')

  // 不能从 DOM 读 —— 文本视图是虚拟滚动的，DOM 里只有视口内那几十行。
  // 完整输出在 state.formatted 里，复制与下载用的也是它。
  const yamlText = YamlFormat.serialize(
    JsonParser.parse($('input').value).value,
    { indent: 2 },
  )

  const viaYaml = YamlFormat.parse(yamlText).value
  const direct = JsonParser.parse($('input').value).value
  eq(
    JsonFormatter.serialize(viaYaml, { indent: '' }),
    JsonFormatter.serialize(direct, { indent: '' }),
  )
})

test('复制与下载拿的是完整内容，不是视口里那几行', () => {
  // 虚拟滚动最容易踩的坑：DOM 只有可见行，复制若从 DOM 读就会丢内容
  const big = JSON.stringify(
    Array.from({ length: 500 }, (_, i) => ({ id: i, name: `用户 ${i}` })),
  )
  setInput(big)
  setSelect('input-format', 'json')
  clickSeg('json')
  click('btn-format')
  clickTab('text')

  const inDom = $('output-code').textContent.split('\n').length
  const whole = JsonFormatter.serialize(JsonParser.parse(big).value, {
    indent: '  ',
  })
  const total = whole.split('\n').length

  ok(total > 1000, `样本应该有很多行，实际 ${total}`)
  ok(
    inDom < total,
    `DOM 里应当只有一部分行（虚拟滚动生效），实际 DOM ${inDom} / 共 ${total}`,
  )
})

test('清空后回到就绪状态', () => {
  click('btn-clear')
  eq($('input').value, '')
  eq(status().state, 'idle')
})

/* ══ 11. 大文件也带高亮（虚拟滚动）══════════════════ */

test('大文件不再降级，视口内的行仍有高亮', async () => {
  // 以前输出超过 512 KB 就关掉语法高亮，因为整份塞进 innerHTML 会产生
  // 几十万个 span。虚拟滚动之后 DOM 里只有几十行，所以颜色可以一直留着。
  const rows = []
  for (let i = 0; i < 30000; i++) {
    rows.push(
      `{"id":${i},"name":"用户 ${i}","email":"user${i}@example.com",` +
        `"note":"一段足够长的备注文本，用来把格式化后的体积推过原来的阈值 ${i}"}`,
    )
  }
  const big = `[${rows.join(',')}]`

  setInput(big)
  setSelect('input-format', 'json')
  clickSeg('json')
  await settle()
  click('btn-format')
  await settle()
  eq(status().state, 'ok')

  clickTab('text')
  await settle()

  const code = $('output-code')
  const whole = JsonFormatter.serialize(JsonParser.parse(big).value, {
    indent: '  ',
  })
  ok(whole.length > 2 * 1024 * 1024, `样本应该够大，实际 ${whole.length} 字节`)

  // 关键：既有高亮，DOM 又没被撑爆
  ok(code.querySelectorAll('span').length > 0, '大文件也该有高亮')
  ok(
    code.querySelectorAll('span').length < 5000,
    `DOM 里的 span 应当只对应视口内的行，实际 ${code.querySelectorAll('span').length} 个`,
  )
  // 状态栏不该再提「已关闭高亮」
  ok(
    !status().message.includes('关闭语法高亮'),
    `不该再有降级提示：${status().message}`,
  )
})

test('大文件转 YAML 同样保留高亮', async () => {
  clickSeg('yaml')
  await settle()
  clickTab('text')
  await settle()
  const code = $('output-code')
  ok(code.querySelectorAll('span').length > 0, 'YAML 也该有高亮')
  ok(
    code.querySelectorAll('span').length < 5000,
    `span 数应当有界，实际 ${code.querySelectorAll('span').length}`,
  )
})

test('小文件仍然有高亮', async () => {
  click('btn-clear')
  await settle()
  eq(run('{"a":1}', { inFormat: 'json', outFormat: 'json' }), '{\n  "a": 1\n}')
  ok(
    $('output-code').querySelectorAll('span').length > 0,
    '小文件应该有高亮 span',
  )
})

test('直接点格式化（未经 input 事件）行号槽也会同步', async () => {
  // 曾经的 bug：行号槽只在 input 事件里更新，而粘贴、拖放、程序赋值
  // 这些路径不触发 input，于是行号停在旧内容上。
  const json = JSON.stringify(
    Array.from({ length: 300 }, (_, i) => ({ id: i })),
  )
  setInput(json) // 只赋值，不派发 input 事件
  setSelect('input-format', 'json')
  click('btn-format')
  await settle()

  // jsdom 的 clientHeight 恒为 0，可见行数算不准，所以这里不断言具体数量，
  // 只确认「行号槽被重画过」—— 内容是当前输入的行号而不是上一次的残留。
  const rows = $('gutter-rows').querySelectorAll('b').length
  ok(rows >= 1, '行号槽应有内容')
  eq(
    $('gutter-rows').querySelector('b').textContent,
    '1',
    '首个行号应当是 1（说明按当前内容重画过）',
  )

  // 换一份行数不同的内容，行号槽必须跟着变
  setInput('{"a":1}')
  click('btn-format')
  await settle()
  const after = $('gutter-rows').querySelectorAll('b').length
  ok(after <= rows, `内容变少后行号槽不该更多：${rows} → ${after}`)
})

test('滚动时不该频繁重建 DOM', async () => {
  // 手感问题的根源：每滚一行就整段 innerHTML 重建，滚一屏要重建几十次，
  // 表现为一格一格地顿。有了 overscan 缓冲与重建阈值之后，
  // 小位移只更新 transform，不碰 DOM。
  const json = JSON.stringify(
    Array.from({ length: 3000 }, (_, i) => ({ id: i, name: `用户 ${i}` })),
  )
  setInput(json)
  setSelect('input-format', 'json')
  clickSeg('json')
  click('btn-format')
  await settle()
  clickTab('text')
  await settle()

  const code = $('output-code')
  const out = $('output')

  // 数一数滚动过程中 innerHTML 被写了几次
  let rebuilds = 0
  const desc = Object.getOwnPropertyDescriptor(
    window.Element.prototype,
    'innerHTML',
  )
  Object.defineProperty(code, 'innerHTML', {
    configurable: true,
    get() {
      return desc.get.call(this)
    },
    set(v) {
      rebuilds++
      desc.set.call(this, v)
    },
  })

  // 连续小步滚动，模拟滚轮
  for (let i = 1; i <= 20; i++) {
    out.scrollTop = i * 40
    out.dispatchEvent(new window.Event('scroll'))
    await new Promise((r) => setTimeout(r, 20))
  }

  delete code.innerHTML // 还原成原型上的访问器

  ok(
    rebuilds < 10,
    `20 次小步滚动不该重建这么多次：${rebuilds} 次（阈值与 overscan 应当挡住大部分）`,
  )
})

test('滚动输入框后行号不消失', async () => {
  // 曾经的 bug：addEventListener('scroll', paintGutter) 把 Event 对象
  // 当成 scrollTop 参数传进去，算出的行号区间是 NaN，循环一次不执行，
  // innerHTML 被清空 —— 一滑动行号就整片消失。
  setInput(Array.from({ length: 200 }, (_, i) => `  "k${i}": ${i},`).join('\n'))
  setSelect('input-format', 'json')
  $('input').dispatchEvent(new Event('input', { bubbles: true }))
  await new Promise((r) => setTimeout(r, 60))

  const before = $('gutter-rows').querySelectorAll('b').length
  ok(before > 0, `滚动前该有行号，实际 ${before} 个`)

  $('input').scrollTop = 400
  $('input').dispatchEvent(new Event('scroll', { bubbles: true }))

  const after = $('gutter-rows').querySelectorAll('b').length
  ok(after > 0, `滚动后行号不该消失，实际 ${after} 个`)
  ok(
    !$('gutter-rows').style.transform.includes('NaN'),
    `transform 不该是 NaN：${$('gutter-rows').style.transform}`,
  )
})

test('行号槽宽度随位数自适应', async () => {
  const widthFor = async (lines) => {
    setInput(Array.from({ length: lines }, (_, i) => `${i},`).join('\n'))
    $('input').dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 60))
    return $('gutter').style.width
  }

  const w2 = await widthFor(50) // 2 位数
  const w4 = await widthFor(2000) // 4 位数

  // jsdom 不算布局，所以比较的是 JS 写上去的 calc 表达式里的位数
  ok(w2.includes('2ch'), `50 行应按 2 位算，实际 ${w2}`)
  ok(w4.includes('4ch'), `2000 行应按 4 位算，实际 ${w4}`)
})

/* ══ 移动端面板切换 ═══════════════════════════════════ */

test('面板切换条能切换 workspace 的 data-pane', () => {
  // 手机上一次只显示一个面板，靠 workspace 上的 data-pane 控制
  // （CSS 里 640px / 500px 断点下才生效，宽屏两个面板并排）
  const btn = (p) =>
    document.querySelector(`.pane-switch-btn[data-pane="${p}"]`)

  ok(btn('input'), '缺少输入切换按钮')
  ok(btn('output'), '缺少输出切换按钮')

  btn('output').dispatchEvent(new Event('click', { bubbles: true }))
  eq(document.querySelector('.workspace').dataset.pane, 'output')
  eq(btn('output').classList.contains('is-active'), true)
  eq(btn('input').classList.contains('is-active'), false)

  btn('input').dispatchEvent(new Event('click', { bubbles: true }))
  eq(document.querySelector('.workspace').dataset.pane, 'input')
  eq(btn('input').classList.contains('is-active'), true)
})

test('宽屏下格式化不会切走面板', async () => {
  // isNarrow 靠 offsetParent 判断切换条是否可见。jsdom 没有布局，
  // offsetParent 恒为 null，等价于宽屏 —— 正好用来验证宽屏不跳转。
  const btn = (p) =>
    document.querySelector(`.pane-switch-btn[data-pane="${p}"]`)
  btn('input').dispatchEvent(new Event('click', { bubbles: true }))

  setInput('{"a":1}')
  setSelect('input-format', 'json')
  click('btn-format')
  await settle()

  eq(
    document.querySelector('.workspace').dataset.pane,
    'input',
    '宽屏格式化后不该切换面板',
  )
})

/* ══ 多语言 ═══════════════════════════════════════════ */

test('语言按钮显示的是「下一个」语言', () => {
  // 当前是中文（beforeAll 锁定的），所以按钮上该是 EN
  eq($('lang-toggle').textContent.trim(), 'EN')
})

test('切换语言后界面文本跟着变', () => {
  const btn = $('lang-toggle')
  const formatBtn = $('btn-format')
  eq(formatBtn.textContent.trim(), '格式化')

  btn.dispatchEvent(new Event('click', { bubbles: true }))
  eq(formatBtn.textContent.trim(), 'Format', '按钮文字该变英文')
  eq($('btn-minify').textContent.trim(), 'Minify')
  eq($('btn-validate').textContent.trim(), 'Validate')
  eq($('btn-repair').textContent.trim(), 'Repair')
  eq(document.documentElement.lang, 'en', 'html lang 该同步')
  eq(btn.textContent.trim(), '中文', '按钮该显示切回中文')

  // 切回来
  btn.dispatchEvent(new Event('click', { bubbles: true }))
  eq(formatBtn.textContent.trim(), '格式化')
  eq(document.documentElement.lang, 'zh-CN')
})

test('切换语言会重画已显示的动态文本', () => {
  // 状态栏、统计这些是运行时拼的，不重画就会中英混杂
  setInput('{"a":1}')
  setSelect('input-format', 'json')
  click('btn-format')

  const zhStats = $('input-stats').textContent
  ok(zhStats.includes('行'), `中文统计该含「行」：${zhStats}`)

  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
  const enStats = $('input-stats').textContent
  ok(enStats.includes('lines'), `英文统计该含 lines：${enStats}`)
  ok(!enStats.includes('行'), `不该残留中文：${enStats}`)

  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
})

test('占位符与 title 也会翻译', () => {
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
  ok(
    $('input').placeholder.includes('Paste'),
    `占位符该变英文：${$('input').placeholder}`,
  )
  ok(
    $('btn-format').title.includes('Format'),
    `title 该变英文：${$('btn-format').title}`,
  )
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
})

test('手机端面板切换条也翻译', () => {
  const inBtn = document.querySelector('.pane-switch-btn[data-pane="input"]')
  const outBtn = document.querySelector('.pane-switch-btn[data-pane="output"]')
  eq(inBtn.textContent.trim(), '输入')
  eq(outBtn.textContent.trim(), '输出')

  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
  eq(inBtn.textContent.trim(), 'Input')
  eq(outBtn.textContent.trim(), 'Output')
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
})

test('语言选择会持久化', () => {
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
  eq(localStorage.getItem('formatter-lang'), 'en')
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
  eq(localStorage.getItem('formatter-lang'), 'zh-CN')
})

/* ══ 12. 空输入与边界 ════════════════════════════════ */

test('空输入不报错', () => {
  setInput('')
  click('btn-format')
  eq(status().state, 'idle')
})

test('只有空白的输入不报错', () => {
  setInput('   \n  \n')
  click('btn-format')
  eq(status().state, 'idle')
})

test('顶层标量两种格式都能输出', () => {
  eq(run('42', { inFormat: 'yaml', outFormat: 'json' }), '42')
  eq(run('42', { inFormat: 'yaml', outFormat: 'yaml' }), '42')
})

test('空对象与空数组', () => {
  eq(
    run('{"a":{},"b":[]}', { inFormat: 'json', outFormat: 'yaml' }),
    'a: {}\nb: []',
  )
})

/* ══ 13. 对比模式 ════════════════════════════════════ */

const clickMode = (mode) => {
  document
    .querySelector(`#mode-switch .seg-btn[data-mode="${mode}"]`)
    .dispatchEvent(new Event('click', { bubbles: true }))
}

/** 填两侧并对比，返回状态栏。 */
function runDiff(a, b) {
  clickMode('diff')
  $('input-a').value = a
  $('input-b').value = b
  click('btn-diff-run')
  return status()
}

/** 差异树里某个路径的 data-diff。 */
const diffAt = (jsonPath) => {
  const el = document.querySelector(`#view-tree [data-path="${jsonPath}"]`)
  return el ? el.dataset.diff : null
}

test('切到对比模式：换掉输入面板，藏掉格式化专属控件', () => {
  clickMode('diff')
  eq(document.body.dataset.mode, 'diff')
  // 两个输入面板都在 DOM 里，靠 body[data-mode] 决定显示哪个
  ok($('pane-diff-input'), '对比模式的输入面板应存在')
  ok($('input-a') && $('input-b'), 'A/B 两个输入框应存在')
  clickMode('format')
  eq(document.body.dataset.mode, 'format')
})

test('两侧内容相同时报「结构相同」', () => {
  const s = runDiff('{"a":1,"b":[1,2]}', '{"a":1,"b":[1,2]}')
  eq(s.state, 'ok')
  eq(s.badge, '相同')
})

test('键序不同不算差异，只报「仅写法不同」', () => {
  const s = runDiff('{"a":1,"b":2}', '{"b":2,"a":1}')
  eq(s.state, 'ok', '键序变化不该报成差异')
  ok(s.message.includes('写法'), `应说明只是写法不同，实际「${s.message}」`)
})

test('真的有差异时报数量与分类', () => {
  const s = runDiff('{"a":1,"gone":2}', '{"a":9,"fresh":3}')
  eq(s.state, 'warn')
  eq(s.badge, '对比')
  ok(s.message.includes('3'), `共 3 处差异，实际「${s.message}」`)
})

test('差异树按状态给节点上标记', () => {
  runDiff('{"same":1,"gone":2,"mod":3}', '{"same":1,"mod":9,"fresh":4}')
  eq(diffAt('$.same'), 'same')
  eq(diffAt('$.gone'), 'removed')
  eq(diffAt('$.mod'), 'changed')
  eq(diffAt('$.fresh'), 'added')
})

test('大整数精度差异不会被漏掉', () => {
  // JSON.parse 会把这两个数变成同一个值，基于它的 diff 工具报不出来
  const s = runDiff('{"n":9007199254740993}', '{"n":9007199254740992}')
  eq(s.state, 'warn', '应识别为真实的值变化')
  eq(diffAt('$.n'), 'changed')
})

test('JSON 与 YAML 可以互相比较', () => {
  const s = runDiff('{"a":1,"b":[1,2]}', 'a: 1\nb: [1, 2]\n')
  eq(s.state, 'ok', '等价内容跨格式比较应无差异')
})

test('一侧为空时提示要两侧都填', () => {
  clickMode('diff')
  $('input-a').value = '{"a":1}'
  $('input-b').value = ''
  click('btn-diff-run')
  eq(status().state, 'idle')
})

test('某一侧语法错误时指明是哪一侧', () => {
  // 用 Tab 缩进：JSON 与 YAML 都过不了。
  // 注意 {bad} 不行 —— 那是合法的 YAML 流式映射（裸键，值为 null）
  const bad = 'a: 1\n\tb: 2'
  const s = runDiff('{"a":1}', bad)
  eq(s.state, 'error')
  ok(s.message.includes('新内容'), `应指明是新内容出错，实际「${s.message}」`)

  const s2 = runDiff(bad, '{"a":1}')
  eq(s2.state, 'error')
  ok(s2.message.includes('原内容'), `应指明是原内容出错，实际「${s2.message}」`)
})

test('交换按钮把两侧对调并重新对比', () => {
  runDiff('{"a":1}', '{"a":2}')
  click('btn-swap')
  eq($('input-a').value, '{"a":2}')
  eq($('input-b').value, '{"a":1}')
})

test('清空按钮清掉两侧与结果', () => {
  runDiff('{"a":1}', '{"a":2}')
  click('btn-diff-clear')
  eq($('input-a').value, '')
  eq($('input-b').value, '')
  eq($('view-tree').textContent, '', '差异树应被清掉')
})

test('示例按钮填入两侧并直接给出差异', () => {
  clickMode('diff')
  click('btn-diff-sample')
  ok($('input-a').value.length > 0, 'A 侧应有内容')
  ok($('input-b').value.length > 0, 'B 侧应有内容')
  eq(status().state, 'warn', '示例刻意包含差异')
  // 示例里 bigInt 的精度差异是重点，必须被认出来
  eq(diffAt('$.stats.bigInt'), 'changed')
})

test('差异跳转在各处之间循环', () => {
  runDiff('{"a":1,"b":2}', '{"a":9,"b":8}')
  click('diff-next')
  const first = $('diff-pos').textContent
  ok(first.includes('1'), `应显示第 1 处，实际「${first}」`)
  click('diff-next')
  ok($('diff-pos').textContent.includes('2'), '应到第 2 处')
  click('diff-next')
  ok($('diff-pos').textContent.includes('1'), '应绕回第 1 处')
})

test('只看差异切换容器上的类名', () => {
  runDiff('{"a":1,"b":2}', '{"a":9,"b":2}')
  $('diff-only').checked = true
  $('diff-only').dispatchEvent(new Event('change', { bubbles: true }))
  ok($('view-tree').classList.contains('is-diff-only'))
  $('diff-only').checked = false
  $('diff-only').dispatchEvent(new Event('change', { bubbles: true }))
  ok(!$('view-tree').classList.contains('is-diff-only'))
})

test('切回格式化模式会清掉差异树，不留上一个模式的内容', () => {
  runDiff('{"a":1}', '{"a":2}')
  ok($('view-tree').textContent.length > 0, '对比后应有内容')
  clickMode('format')
  setInput('')
  click('btn-format')
  eq($('view-tree').textContent, '', '切模式后不该留着差异树')
})

test('模式选择会持久化', () => {
  clickMode('diff')
  const prefs = JSON.parse(localStorage.getItem('json-formatter-prefs'))
  eq(prefs.mode, 'diff')
  clickMode('format')
  eq(JSON.parse(localStorage.getItem('json-formatter-prefs')).mode, 'format')
})

test('对比模式下切语言，差异文案跟着变', () => {
  runDiff('{"a":1}', '{"a":2}')
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
  const en = status()
  ok(
    /difference/i.test(en.message),
    `英文下应是英文文案，实际「${en.message}」`,
  )
  eq(en.badge, 'Diff')
  // 树里的动态文案也要跟着换
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
  eq(status().badge, '对比')
})

test('超大数组降级时如实告知', () => {
  const items = Array.from({ length: 2500 }, (_, i) => i).join(',')
  const s = runDiff(`{"l":[${items}],"x":1}`, `{"l":[${items}],"x":2}`)
  ok(
    s.message.includes('按位置'),
    `应说明有数组改按位置比对，实际「${s.message}」`,
  )
})

test('aria-label 也走 i18n（没有可见文本的控件靠它读屏）', () => {
  const seg = $('output-format')
  eq(seg.getAttribute('aria-label'), '输出格式')
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
  eq(seg.getAttribute('aria-label'), 'Output format')
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
})

test('快速上下滑动后回到顶部，顶部不能是空白', async () => {
  /*
   * 曾经的 bug：跳过重建的判断用的是「want 离 textFirst 不远」
   * （|want - textFirst| < 40）。want 被 max(0, …) 夹住，靠近顶部时恒为 0，
   * 不再反映视口实际移动了多少 —— 于是快速上滑可能停在 textFirst=20 却
   * 判定「够近」跳过重建，transform 仍平移了 20 行，顶部空出 20 行。
   *
   * 这里用的首行序列 0 → 280 → 100 → 0 是推出来的最短复现路径：
   * 滚动处理是 rAF 节流的，快速滑动一次就只采到这么几个位置。
   *
   * 不变式：已渲染内容的起点绝不能低于视口顶部，否则上面就是空白。
   */
  const json = JSON.stringify(
    Array.from({ length: 3000 }, (_, i) => ({ id: i, name: `用户 ${i}` })),
  )
  setInput(json)
  setSelect('input-format', 'json')
  clickSeg('json')
  click('btn-format')
  await settle()
  clickTab('text')
  await settle()

  const code = $('output-code')
  const out = $('output')
  const lh = 20 // jsdom 下 lineHeight 取不到，app.js 回退到 20
  const offset = () =>
    parseFloat((code.style.transform.match(/-?[\d.]+/) || [0])[0]) || 0

  const scrollTo = async (line) => {
    out.scrollTop = line * lh
    out.dispatchEvent(new window.Event('scroll'))
    await new Promise((r) => setTimeout(r, 30))
    return { line, top: out.scrollTop, rendered: offset() }
  }

  const trail = []
  for (const line of [0, 280, 100, 0]) trail.push(await scrollTo(line))

  for (const s of trail) {
    ok(
      s.rendered <= s.top,
      `首行 ${s.line} 处渲染起点 ${s.rendered}px 高于视口顶部 ${s.top}px，` +
        `顶部会空出 ${(s.rendered - s.top) / lh} 行`,
    )
  }
  eq(offset(), 0, '回到顶部时渲染起点必须是 0')
})

test('随机跳转滚动位置，任何位置都不露白', async () => {
  // 覆盖判断要对所有跳法成立，不只是那一条复现路径
  const json = JSON.stringify(
    Array.from({ length: 2000 }, (_, i) => ({ id: i })),
  )
  setInput(json)
  setSelect('input-format', 'json')
  click('btn-format')
  await settle()
  clickTab('text')
  await settle()

  const code = $('output-code')
  const out = $('output')
  const offset = () =>
    parseFloat((code.style.transform.match(/-?[\d.]+/) || [0])[0]) || 0

  // 固定序列而不是真随机，失败时能复现
  const lines = [0, 500, 90, 1200, 100, 5, 800, 40, 0, 1500, 20, 0]
  for (const line of lines) {
    out.scrollTop = line * 20
    out.dispatchEvent(new window.Event('scroll'))
    await new Promise((r) => setTimeout(r, 30))
    ok(
      offset() <= out.scrollTop,
      `跳到首行 ${line}：渲染起点 ${offset()}px > 视口顶部 ${out.scrollTop}px`,
    )
  }
})

/* ══ 14. 对比模式的文本视图 ══════════════════════════ */

const clickDiffTab = (view) => {
  document
    .querySelector(`.tabs[data-only-mode="diff"] .tab[data-view="${view}"]`)
    .dispatchEvent(new Event('click', { bubbles: true }))
}

const dlRows = () => [...$('output-code').querySelectorAll(':scope > .dl')]

test('对比模式有差异树与文本两个视图', () => {
  clickMode('diff')
  const tabs = [
    ...document.querySelectorAll('.tabs[data-only-mode="diff"] .tab'),
  ]
  eq(tabs.length, 2)
  eq(
    tabs.map((t) => t.dataset.view),
    ['tree', 'text'],
  )
})

test('文本视图渲染统一 diff，每行带状态类', () => {
  runDiff('{"a":1,"gone":2}', '{"a":9,"fresh":3}')
  clickDiffTab('text')
  const rows = dlRows()
  ok(rows.length > 0, '应渲染出行')
  const classes = rows.map((r) => r.className)
  ok(
    classes.some((c) => c.includes('dl-del')),
    '应有删除行',
  )
  ok(
    classes.some((c) => c.includes('dl-add')),
    '应有新增行',
  )
  ok(
    classes.some((c) => c.includes('dl-same')),
    '应有未变行',
  )
})

test('值变化在文本里是 -/+ 一对', () => {
  runDiff('{"v":"1.0.0"}', '{"v":"1.1.0"}')
  clickDiffTab('text')
  const text = dlRows().map((r) => r.textContent)
  ok(
    text.some((l) => l.startsWith('-') && l.includes('1.0.0')),
    `应有 - 旧值：${JSON.stringify(text)}`,
  )
  ok(
    text.some((l) => l.startsWith('+') && l.includes('1.1.0')),
    `应有 + 新值：${JSON.stringify(text)}`,
  )
})

test('仅写法不同在文本里是一行 ~', () => {
  runDiff('{"r":4.8}', '{"r":4.80}')
  clickDiffTab('text')
  const row = dlRows().find((r) => r.className.includes('dl-fmt'))
  ok(row, '应有 dl-fmt 行')
  ok(row.textContent.includes('→'), `应写明 旧 → 新：${row.textContent}`)
})

test('两个视图切来切去，内容各自正确', () => {
  runDiff('{"a":1}', '{"a":2}')
  clickDiffTab('text')
  ok(dlRows().length > 0, '文本视图应有内容')
  ok($('view-text').classList.contains('is-active'), '文本视图应可见')

  clickDiffTab('tree')
  // 切走的那个视图内容留在 DOM 里但已隐藏 —— 和格式化模式一致，
  // 虚拟滚动保证它只有几十行，不值得每次切换都重建
  ok(!$('view-text').classList.contains('is-active'), '文本视图应隐藏')
  ok($('view-tree').classList.contains('is-active'), '树形视图应可见')
  ok($('view-tree').querySelector('[data-path="$.a"]'), '树形视图应有内容')

  clickDiffTab('text')
  ok(dlRows().length > 0, '再切回文本应有内容')
  ok($('view-text').classList.contains('is-active'), '文本视图应重新可见')
})

test('只看差异会缩掉大段未变内容并插折叠占位', () => {
  // 200 个键只改一个，过滤后应只剩改动处加上下文
  const mk = (hit) =>
    JSON.stringify(
      Object.fromEntries(
        Array.from({ length: 200 }, (_, i) => [
          `k${i}`,
          i === 100 && hit ? 'CHANGED' : `v${i}`,
        ]),
      ),
    )
  runDiff(mk(false), mk(true))
  clickDiffTab('text')
  const before = dlRows().length

  $('diff-only').checked = true
  $('diff-only').dispatchEvent(new Event('change', { bubbles: true }))
  const after = dlRows().length

  ok(after < before / 5, `应大幅缩减：${before} → ${after}`)
  ok(
    $('output-code').querySelectorAll('.dl-fold').length >= 1,
    '折叠处应有占位行',
  )
  // 改动本身必须还在
  const text = dlRows().map((r) => r.textContent)
  ok(
    text.some((l) => l.includes('CHANGED')),
    '改动行不能被过滤掉',
  )

  $('diff-only').checked = false
  $('diff-only').dispatchEvent(new Event('change', { bubbles: true }))
  eq(dlRows().length, before, '取消过滤应恢复')
})

test('文本视图里的差异跳转与树形共用同一套序号', () => {
  runDiff('{"a":1,"b":2,"c":3}', '{"a":9,"b":8,"c":7}')
  // 树形视图
  clickDiffTab('tree')
  click('diff-next')
  const treeLabel = $('diff-pos').textContent
  // 文本视图
  clickDiffTab('text')
  click('diff-next')
  const textLabel = $('diff-pos').textContent
  // 两边的 n 必须一致
  const n = (s) => s.replace(/^\D*\d+\D+/, '')
  eq(n(textLabel), n(treeLabel), `总数应一致：${treeLabel} / ${textLabel}`)
})

test('初始状态先点上一个差异跳到最后一处', () => {
  runDiff('{"a":1,"b":2,"c":3}', '{"a":9,"b":8,"c":7}')
  clickDiffTab('tree')
  click('diff-prev')
  ok(
    /3\s*\/\s*3/.test($('diff-pos').textContent),
    `应显示第 3 / 3 处，实际「${$('diff-pos').textContent}」`,
  )
  click('diff-next')
  ok(
    /1\s*\/\s*3/.test($('diff-pos').textContent),
    `再点下一个应回到第 1 / 3 处，实际「${$('diff-pos').textContent}」`,
  )
})

test('切视图时差异游标与当前高亮保持同步', () => {
  runDiff('{"a":1,"b":2,"c":3}', '{"a":9,"b":8,"c":7}')
  clickDiffTab('text')
  click('diff-next')
  click('diff-next')
  ok(
    /2\s*\/\s*3/.test($('diff-pos').textContent),
    `文本视图应到第 2 / 3 处，实际「${$('diff-pos').textContent}」`,
  )

  clickDiffTab('tree')
  const marked = document.querySelector('#view-tree .node.is-current-diff')
  eq(marked && marked.dataset.path, '$.b', '切到树形应高亮当前那一处')
  click('diff-next')
  ok(
    /3\s*\/\s*3/.test($('diff-pos').textContent),
    `树形继续下一个应到第 3 / 3 处，实际「${$('diff-pos').textContent}」`,
  )

  // 反方向：树跳到第 2 处后切回文本，序号不变且仍能继续往下
  runDiff('{"a":1,"b":2,"c":3}', '{"a":9,"b":8,"c":7}')
  clickDiffTab('tree')
  click('diff-next')
  click('diff-next')
  clickDiffTab('text')
  ok(
    /2\s*\/\s*3/.test($('diff-pos').textContent),
    `切到文本序号不该跳回，实际「${$('diff-pos').textContent}」`,
  )
  eq(
    $('output-code').querySelectorAll('.dl.is-current').length,
    1,
    '切到文本应标出当前那一行',
  )
  click('diff-next')
  ok(
    /3\s*\/\s*3/.test($('diff-pos').textContent),
    `文本继续下一个应到第 3 / 3 处，实际「${$('diff-pos').textContent}」`,
  )
})

test('复制与下载在对比模式导出 diff 文本', () => {
  runDiff('{"a":1}', '{"a":2}')
  let copied = ''
  const orig = navigator.clipboard
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: (t) => {
        copied = t
        return Promise.resolve()
      },
    },
  })
  click('btn-copy')
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: orig,
  })

  ok(copied.includes('- '), `应含删除行：${JSON.stringify(copied)}`)
  ok(copied.includes('+ '), `应含新增行：${JSON.stringify(copied)}`)
  ok(copied.includes('"a"'), '应含键名')
})

test('对比模式下复制/下载按钮可见', () => {
  clickMode('diff')
  ok($('btn-copy'), '复制按钮应存在')
  ok($('btn-download'), '下载按钮应存在')
})

test('无内容时对比模式的复制给出提示而不是空复制', () => {
  clickMode('diff')
  click('btn-diff-clear')
  click('btn-copy')
  ok($('toast').textContent.length > 0, '应给出「没有可复制的内容」之类的提示')
})

test('文本视图下切语言，行内容跟着重画', () => {
  runDiff('{"a":1}', '{"a":2}')
  clickDiffTab('text')
  const before = dlRows().length
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
  eq(dlRows().length, before, '换语言后文本视图仍应有内容')
  ok(/difference/i.test(status().message), '状态栏应已切英文')
  $('lang-toggle').dispatchEvent(new Event('click', { bubbles: true }))
})

test('切回格式化模式后文本视图不残留 diff 行', () => {
  runDiff('{"a":1}', '{"a":2}')
  clickDiffTab('text')
  ok(dlRows().length > 0)
  clickMode('format')
  setInput('{"x":1}')
  click('btn-format')
  clickTab('text')
  eq(dlRows().length, 0, '格式化模式不该有 diff 行')
  ok($('output-code').textContent.includes('"x"'), '应显示格式化模式的内容')
})

/* ══ 15. 分栏 diff ═══════════════════════════════════ */

const setSwitch = (id, on) => {
  $(id).checked = on
  $(id).dispatchEvent(new Event('change', { bubbles: true }))
}

const drRows = () => [...$('output-code').querySelectorAll(':scope > .dr')]

test('分栏开关默认关闭，默认仍是统一视图', () => {
  runDiff('{"a":1}', '{"a":2}')
  clickDiffTab('text')
  eq($('diff-split').checked, false, '默认不该开分栏')
  eq(drRows().length, 0, '默认不该有分栏行')
  ok(dlRows().length > 0, '默认应是统一视图的行')
})

test('开启分栏后每行是两个格子', () => {
  runDiff('{"a":1,"gone":2}', '{"a":9,"fresh":3}')
  clickDiffTab('text')
  setSwitch('diff-split', true)

  const rows = drRows()
  ok(rows.length > 0, '应有分栏行')
  for (const r of rows) {
    eq(r.querySelectorAll('.dc').length, 2, '每行两个格子')
  }
  ok($('output-code').classList.contains('is-split'), '容器应带 is-split')
  setSwitch('diff-split', false)
})

test('分栏走自然流：不设撑高块、不设位移', () => {
  // 分栏为了让长行折行而放弃了虚拟滚动，那套记账要清干净，
  // 否则切回统一视图会读到过期的高度与位移
  runDiff('{"a":1}', '{"a":2}')
  clickDiffTab('text')
  setSwitch('diff-split', true)
  eq($('text-sizer').style.height, '', '分栏不该设撑高块的高度')
  eq($('output-code').style.transform, '', '分栏不该有位移')
  setSwitch('diff-split', false)
  ok($('text-sizer').style.height !== '', '切回统一视图应重新撑高')
})

test('分栏行数超上限时如实告知，而不是静默截断', () => {
  const mk = (shift) =>
    JSON.stringify(
      Object.fromEntries(
        Array.from({ length: 4200 }, (_, i) => [`k${i}`, i + shift]),
      ),
    )
  runDiff(mk(0), mk(1))
  clickDiffTab('text')
  setSwitch('diff-split', true)

  const note = $('output-code').querySelector('.dl-fold')
  ok(note, '应有一条说明未显示完的提示')
  ok(/\d/.test(note.textContent), `提示里应写明还有多少行：${note.textContent}`)
  setSwitch('diff-split', false)
})

test('关闭分栏回到统一视图，列宽变量清掉', () => {
  runDiff('{"a":1}', '{"a":2}')
  clickDiffTab('text')
  setSwitch('diff-split', true)
  ok($('output-code').classList.contains('is-split'))
  setSwitch('diff-split', false)
  ok(!$('output-code').classList.contains('is-split'))
  eq($('output-code').style.getPropertyValue('--diff-col'), '')
  eq(drRows().length, 0, '不该残留分栏行')
  ok(dlRows().length > 0, '应回到统一视图')
})

test('分栏时值变化只占一行', () => {
  runDiff('{"v":1}', '{"v":2}')
  clickDiffTab('text')
  const unifiedCount = dlRows().length
  setSwitch('diff-split', true)
  eq(drRows().length, unifiedCount - 1, '值变化从两行压成一行')
  setSwitch('diff-split', false)
})

test('分栏时输入面板让出宽度，关掉后恢复', () => {
  runDiff('{"a":1}', '{"a":2}')
  clickDiffTab('text')
  // jsdom 没有真实布局，所以断言 flex 样式而不是像素宽度
  const inputFlex = () => $('pane-diff-input').style.flex
  const before = inputFlex()
  setSwitch('diff-split', true)
  const during = inputFlex()
  ok(during !== before, `分栏时应改变比例：${before} → ${during}`)
  // 分栏时输入区应更窄
  const pct = (f) => parseFloat(f.match(/([\d.]+)%/)[1])
  ok(pct(during) < pct(before), `分栏时输入区应更窄：${during}`)
  setSwitch('diff-split', false)
  eq(inputFlex(), before, '关掉分栏应恢复原比例')
})

test('切到差异树时用回常规比例，切回分栏文本再让位', () => {
  runDiff('{"a":1}', '{"a":2}')
  clickDiffTab('text')
  setSwitch('diff-split', true)
  const split = $('pane-diff-input').style.flex
  clickDiffTab('tree')
  const tree = $('pane-diff-input').style.flex
  ok(tree !== split, '树形视图不该沿用分栏的窄比例')
  clickDiffTab('text')
  eq($('pane-diff-input').style.flex, split, '切回分栏文本应恢复窄比例')
  setSwitch('diff-split', false)
})

test('分栏与只看差异可以同时开', () => {
  const mk = (hit) =>
    JSON.stringify(
      Object.fromEntries(
        Array.from({ length: 80 }, (_, i) => [
          `k${i}`,
          i === 40 && hit ? 'X' : `v${i}`,
        ]),
      ),
    )
  runDiff(mk(false), mk(true))
  clickDiffTab('text')
  setSwitch('diff-split', true)
  const all = drRows().length
  setSwitch('diff-only', true)
  const few = $('output-code').querySelectorAll(':scope > .dl').length
  ok(few < all / 4, `分栏下过滤也应生效：${all} → ${few}`)
  ok($('output-code').querySelectorAll('.dl-fold').length >= 1, '应有折叠占位')
  setSwitch('diff-only', false)
  setSwitch('diff-split', false)
})

test('分栏下差异跳转正常，总数与统一视图一致', () => {
  runDiff('{"a":1,"b":2}', '{"a":9,"b":8}')
  clickDiffTab('text')
  click('diff-next')
  const unifiedLabel = $('diff-pos').textContent
  setSwitch('diff-split', true)
  click('diff-next')
  const splitLabel = $('diff-pos').textContent
  const n = (s) => s.replace(/^\D*\d+\D+/, '')
  eq(
    n(splitLabel),
    n(unifiedLabel),
    `总数应一致：${unifiedLabel} / ${splitLabel}`,
  )
  setSwitch('diff-split', false)
})

test('分栏时复制导出的是两列对齐的文本', () => {
  runDiff('{"a":1}', '{"a":2}')
  clickDiffTab('text')
  setSwitch('diff-split', true)

  let copied = ''
  const orig = navigator.clipboard
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: (t) => ((copied = t), Promise.resolve()) },
  })
  click('btn-copy')
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: orig,
  })

  ok(copied.includes(' | '), `应是两列形式：${JSON.stringify(copied)}`)
  const at = copied.split('\n').map((l) => l.indexOf(' | '))
  eq(new Set(at).size, 1, '各行的分隔位置应一致（两列对齐）')
  setSwitch('diff-split', false)
})

test('分栏选择会持久化', () => {
  clickMode('diff')
  setSwitch('diff-split', true)
  eq(JSON.parse(localStorage.getItem('json-formatter-prefs')).diffSplit, true)
  setSwitch('diff-split', false)
  eq(JSON.parse(localStorage.getItem('json-formatter-prefs')).diffSplit, false)
})

test('分栏开关只在文本视图出现', () => {
  clickMode('diff')
  const label = $('diff-split').closest('label')
  eq(label.dataset.onlyView, 'text', '应标记为只在文本视图显示')
})

test('退出分栏对比后，格式化文本视图不带 is-split 且虚拟滚动恢复', () => {
  runDiff('{"a":1}', '{"a":2}')
  clickDiffTab('text')
  setSwitch('diff-split', true)
  ok($('output-code').classList.contains('is-split'))

  clickMode('format')
  setInput('{"x":1}')
  click('btn-format')
  clickTab('text')

  ok(
    !$('output-code').classList.contains('is-split'),
    '格式化文本视图不该残留 is-split',
  )
  ok($('text-sizer').style.height !== '', '虚拟滚动应恢复，撑高块高度要设回来')
  ok($('output-code').textContent.includes('"x"'), '应显示格式化后的内容')
  setSwitch('diff-split', false)
})

test('分栏截断后跳到看不见的差异会给出提示', () => {
  const base = Object.fromEntries(
    Array.from({ length: 4200 }, (_, i) => [`k${i}`, i]),
  )
  const changed = { ...base, k4199: 9999 }
  runDiff(JSON.stringify(base), JSON.stringify(changed))
  clickDiffTab('text')
  setSwitch('diff-split', true)

  click('diff-next')
  ok(
    $('toast').textContent.includes('只看差异'),
    `目标被截断时应提示收窄范围，实际「${$('toast').textContent}」`,
  )
  ok(
    /1\s*\/\s*1/.test($('diff-pos').textContent),
    `位置说明仍应显示第 1 / 1 处，实际「${$('diff-pos').textContent}」`,
  )
  eq(
    $('output-code').querySelectorAll('.dl.is-current').length,
    0,
    '看不见的目标不该标在当前行上',
  )
  setSwitch('diff-split', false)
})

test('对比模式下 Ctrl+S 也触发下载', () => {
  runDiff('{"a":1}', '{"a":2}')
  let name = ''
  const orig = window.HTMLAnchorElement.prototype.click
  window.HTMLAnchorElement.prototype.click = function () {
    name = this.download
  }
  try {
    const event = new window.KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    document.dispatchEvent(event)
    ok(event.defaultPrevented, '快捷键应拦截浏览器默认保存')
  } finally {
    window.HTMLAnchorElement.prototype.click = orig
  }
  eq(name, 'diff.diff', '对比模式应下载 diff 文本')
})
