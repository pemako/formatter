/**
 * tree.js 的 DOM 层测试（jsdom）。
 * 运行：node test-tree.js
 *
 * 覆盖懒渲染、展开/折叠、搜索命中与高亮 —— 这些逻辑在浏览器里
 * 手工点很难回归，放在这里跑一次就能全查。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const vm = require('vm')

let JSDOM
try {
  ;({ JSDOM } = require('jsdom'))
} catch (_) {
  console.error('本文件需要 jsdom。先安装：\n\n  npm install --no-save jsdom\n')
  process.exit(2)
}

/* ── 搭环境 ───────────────────────────────────────── */

const dom = new JSDOM('<!DOCTYPE html><div id="tree"></div>', {
  pretendToBeVisual: true,
})
const { window } = dom

// jsdom 不实现 scrollIntoView，补个空桩；滚动行为不在本文件的测试范围内
window.Element.prototype.scrollIntoView = function () {}

const sandbox = {
  window,
  document: window.document,
  Node: window.Node,
  Intl,
  TextEncoder,
  console,
  JSON,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)

for (const file of ['parser.js', 'formatter.js', 'tree.js']) {
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, file), 'utf8'),
    sandbox,
    { filename: file },
  )
}

const { parse } = sandbox.window.JsonParser
const { TreeView, pathToString } = sandbox.window.JsonTree

/* ── 迷你框架 ─────────────────────────────────────── */

let passed = 0
const failures = []

function test(name, fn) {
  try {
    fn()
    passed++
  } catch (err) {
    failures.push({ name, message: err.message })
  }
}

function eq(actual, expected, note) {
  if (actual !== expected) {
    throw new Error(
      `${note ? note + ': ' : ''}实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`,
    )
  }
}
const ok = (cond, note) => {
  if (!cond) throw new Error(note || '断言失败')
}

/** 新建一个挂在干净容器上的 TreeView，并渲染给定 JSON。 */
function mount(json) {
  const container = window.document.createElement('div')
  window.document.body.appendChild(container)
  const view = new TreeView(container, {})
  view.render(parse(json).value)
  return { view, container }
}

const rootNodes = (container) => container.querySelectorAll(':scope > .node')

/* ══ 路径生成 ═══════════════════════════════════════ */

test('pathToString 三种片段形式', () => {
  eq(pathToString([]), '$')
  eq(pathToString(['users', 0, 'name']), '$.users[0].name')
  eq(pathToString(['a-b']), '$["a-b"]')
  eq(pathToString(['']), '$[""]')
  eq(pathToString([0, 1, 2]), '$[0][1][2]')
})

/* ══ 渲染结构 ═══════════════════════════════════════ */

test('根节点是容器的直接子元素', () => {
  const { container } = mount('{"a":1}')
  eq(rootNodes(container).length, 1, '容器下应恰好一个根 .node')
  eq(
    container.firstElementChild.classList.contains('node'),
    true,
    '首个子元素应带 node 类',
  )
})

test('标量子节点全部渲染', () => {
  const { container } = mount('{"a":1,"b":"x","c":true,"d":null}')
  eq(container.querySelectorAll('.node-key').length, 4, 'node-key 数')
  eq(container.querySelectorAll('.node-value').length, 4, 'node-value 数')
})

test('数组下标作为键渲染', () => {
  const { container } = mount('[10,20,30]')
  const keys = [...container.querySelectorAll('.node-key')].map(
    (n) => n.textContent,
  )
  eq(JSON.stringify(keys), JSON.stringify(['0', '1', '2']))
})

test('键与值带上正确的 token 类', () => {
  const { container } = mount('{"k":"s","n":1,"b":true,"z":null}')
  const cls = (sel) => container.querySelector(sel).className
  ok(cls('.node-key').includes('tok-key'), '键应有 tok-key')
  const values = [...container.querySelectorAll('.node-value')].map(
    (n) => n.className,
  )
  ok(values[0].includes('tok-string'), 'tok-string')
  ok(values[1].includes('tok-number'), 'tok-number')
  ok(values[2].includes('tok-bool'), 'tok-bool')
  ok(values[3].includes('tok-null'), 'tok-null')
})

test('键渲染时带引号，数组下标不带', () => {
  const { container } = mount('{"a":1}')
  eq(container.querySelector('.node-key').textContent, '"a"')
  const arr = mount('[1]')
  eq(arr.container.querySelector('.node-key').textContent, '0')
})

test('空对象/空数组不给折叠箭头', () => {
  const { container } = mount('{"e":{},"f":[]}')
  eq(container.querySelectorAll('.twisty').length, 1, '只有根节点该有箭头')
})

test('每行都有复制路径按钮，data-path 正确', () => {
  const { view, container } = mount('{"users":[{"name":"Ada"}]}')
  view.expandAll() // 最深一层默认折叠，先全展开
  const paths = [...container.querySelectorAll('.node')].map(
    (n) => n.dataset.path,
  )
  ok(paths.includes('$'), '根路径')
  ok(paths.includes('$.users'), '$.users')
  ok(paths.includes('$.users[0]'), '$.users[0]')
  ok(
    paths.includes('$.users[0].name'),
    `$.users[0].name，实际有 ${JSON.stringify(paths)}`,
  )
})

/* ══ 懒渲染与折叠 ═══════════════════════════════════ */

test('默认自动展开两层', () => {
  // 三层结构：第三层应初始折叠
  const { container } = mount('{"L1":{"L2":{"L3":{"x":1}}}}')
  const byPath = (p) => container.querySelector(`[data-path="${p}"]`)
  eq(byPath('$').classList.contains('is-collapsed'), false, '根应展开')
  eq(byPath('$.L1').classList.contains('is-collapsed'), false, '第一层应展开')
  ok(byPath('$.L1.L2'), '第二层应已渲染')
  eq(byPath('$.L1.L2').classList.contains('is-collapsed'), true, '第二层应折叠')
})

test('折叠的分支其子节点尚未渲染（懒加载）', () => {
  const { container } = mount('{"L1":{"L2":{"L3":{"deep":1}}}}')
  eq(
    container.querySelector('[data-path="$.L1.L2.L3"]'),
    null,
    '折叠分支的子节点不应存在',
  )
})

test('展开折叠分支后子节点被创建', () => {
  const { view, container } = mount('{"L1":{"L2":{"L3":{"deep":1}}}}')
  const target = container.querySelector('[data-path="$.L1.L2"]')
  view.toggle(target, false)
  ok(
    container.querySelector('[data-path="$.L1.L2.L3"]'),
    '展开后应渲染出子节点',
  )
})

test('折叠/展开切换 is-collapsed 类', () => {
  const { view, container } = mount('{"a":{"b":1}}')
  const node = container.querySelector('[data-path="$.a"]')
  view.toggle(node, true)
  eq(node.classList.contains('is-collapsed'), true)
  view.toggle(node, false)
  eq(node.classList.contains('is-collapsed'), false)
})

test('expandAll 展开所有分支', () => {
  const { view, container } = mount('{"a":{"b":{"c":{"d":{"e":1}}}}}')
  view.expandAll()
  eq(
    container.querySelectorAll('.node.is-collapsed').length,
    0,
    '不应残留折叠节点',
  )
  ok(container.querySelector('[data-path="$.a.b.c.d.e"]'), '最深层应已渲染')
})

test('collapseAll 折叠除根以外的分支', () => {
  const { view, container } = mount('{"a":{"b":1},"c":{"d":2}}')
  view.expandAll()
  view.collapseAll()
  eq(
    container.firstElementChild.classList.contains('is-collapsed'),
    false,
    '根应保持展开',
  )
  eq(
    container
      .querySelector('[data-path="$.a"]')
      .classList.contains('is-collapsed'),
    true,
  )
})

test('超长数组分批渲染并给出「显示更多」', () => {
  const big = JSON.stringify(Array.from({ length: 500 }, (_, i) => i))
  const { view, container } = mount(big)
  const rendered = () => container.querySelectorAll('.node-key').length
  eq(rendered(), 200, '首批应为 200 条')

  const more = container.querySelector('.more-btn')
  ok(more, '应有「显示更多」按钮')
  ok(
    more.textContent.includes('300'),
    `按钮应写明剩余 300 条，实际「${more.textContent}」`,
  )

  more.click()
  eq(rendered(), 400, '再点一次应到 400 条')
  container.querySelector('.more-btn').click()
  eq(rendered(), 500, '第三批应补齐 500 条')
  eq(container.querySelector('.more-btn'), null, '全部渲染后不应再有按钮')
})

test('expandAll 会消化所有待加载批次', () => {
  const big = JSON.stringify({
    items: Array.from({ length: 450 }, (_, i) => ({ i })),
  })
  const { view, container } = mount(big)
  view.expandAll()
  eq(container.querySelectorAll('.more-btn').length, 0, '不应残留未加载批次')
  ok(
    container.querySelector('[data-path="$.items[449].i"]'),
    '最后一项应已渲染',
  )
})

test('expandAll 返回展开数量与是否截断', () => {
  const { view } = mount('{"a":{"b":1},"c":{"d":2}}')
  const r = view.expandAll()
  eq(r.truncated, false, '小结构不该截断')
  ok(r.expanded >= 3, `应展开根与两个分支，实际 ${r.expanded}`)
})

test('expandAll 有节点上限，不会无限铺 DOM', () => {
  // 造一个分支数远超上限的结构：6000 个对象，每个都是可展开分支
  const wide = JSON.stringify(
    Object.fromEntries(
      Array.from({ length: 6000 }, (_, i) => [`k${i}`, { v: i }]),
    ),
  )
  const { view, container } = mount(wide)
  const r = view.expandAll()

  eq(r.truncated, true, '超过上限应报告截断')
  ok(r.expanded <= 5001, `展开数应受限，实际 ${r.expanded}`)
  // 关键：DOM 数量有界，不是把 6000 个分支全铺开
  ok(
    container.querySelectorAll('.node').length < 20000,
    `DOM 应有界，实际 ${container.querySelectorAll('.node').length}`,
  )
})

test('expandAll 是线性的，不随规模平方增长', () => {
  // 曾经的 bug：每轮都 querySelectorAll 整个容器，数据翻倍耗时翻三倍。
  //
  // 直接断言墙上时钟会因机器负载偶发失败（实测同一份代码在 2.5x～3.1x 之间
  // 波动），所以取三轮里的最小值 —— 最小值受干扰最小，最接近真实成本。
  // 阈值放到 4x：平方级会是 4x 以上且随规模继续恶化，线性顶多 2x 出头，
  // 中间这段留给噪声。
  const build = (n) =>
    JSON.stringify(
      Array.from({ length: n }, (_, i) => ({
        id: i,
        nest: { a: i, b: { c: i } },
      })),
    )

  const best = (n) => {
    let min = Infinity
    for (let round = 0; round < 3; round++) {
      const { view } = mount(build(n))
      const t = Date.now()
      view.expandAll()
      min = Math.min(min, Date.now() - t)
    }
    return Math.max(min, 1)
  }

  const small = best(300)
  const large = best(600)
  ok(
    large < small * 4,
    `翻倍后耗时不该接近平方级：${small}ms → ${large}ms（${(large / small).toFixed(1)}x）`,
  )
})

test('collapseAll 会释放已展开的 DOM，而不只是加 class', () => {
  // 曾经的 bug：折叠只给几万个节点加 class，DOM 仍然全在，
  // 之后每次查询都要遍历它们
  const big = JSON.stringify(
    Array.from({ length: 400 }, (_, i) => ({ id: i, nest: { a: i } })),
  )
  const { view, container } = mount(big)

  view.expandAll()
  const expanded = container.querySelectorAll('.node').length
  ok(expanded > 800, `展开后应有大量节点，实际 ${expanded}`)

  view.collapseAll()
  const collapsed = container.querySelectorAll('.node').length
  ok(
    collapsed < expanded / 2,
    `折叠后 DOM 应大幅减少：${expanded} → ${collapsed}`,
  )
  eq(
    container.firstElementChild.classList.contains('is-collapsed'),
    false,
    '根应保持展开',
  )
})

test('collapseAll 之后仍可正常展开与搜索', () => {
  const { view, container } = mount('{"a":{"b":{"c":"needle"}}}')
  view.expandAll()
  view.collapseAll()

  // 折叠是靠重建树实现的，要确认重建后功能完好
  eq(view.search('needle'), 1, '重建后搜索应仍能命中')
  const r = view.expandAll()
  ok(r.expanded > 0, '重建后应还能展开')
  ok(container.querySelector('[data-path="$.a.b.c"]'), '深层节点应可再次渲染')
})

/* ══ 折叠预览 ═══════════════════════════════════════ */

test('折叠时显示内容预览', () => {
  const { container } = mount('{"L1":{"L2":{"name":"Ada","age":36}}}')
  const preview = container.querySelector('[data-path="$.L1.L2"] .node-preview')
  ok(preview, '应有预览元素')
  ok(
    preview.textContent.includes('name'),
    `预览应含键名，实际「${preview.textContent}」`,
  )
  ok(preview.textContent.includes('Ada'), '预览应含值')
})

test('子节点数量正确显示', () => {
  const { container } = mount('{"obj":{"a":1,"b":2,"c":3},"arr":[1,2]}')
  const objCount = container.querySelector(
    '[data-path="$.obj"] .node-count',
  ).textContent
  const arrCount = container.querySelector(
    '[data-path="$.arr"] .node-count',
  ).textContent
  ok(
    objCount.includes('3') && objCount.includes('键'),
    `对象应报 3 个键，实际「${objCount}」`,
  )
  ok(
    arrCount.includes('2') && arrCount.includes('项'),
    `数组应报 2 项，实际「${arrCount}」`,
  )
})

/* ══ 搜索 ═══════════════════════════════════════════ */

test('搜索命中键与值', () => {
  const { view } = mount('{"name":"Ada","nickname":"Adie","other":1}')
  eq(view.search('name'), 2, 'name 与 nickname 两个键')
  eq(view.search('Ad'), 2, 'Ada 与 Adie 两个值都含 Ad')
  eq(view.search('Ada'), 1, '只有 Ada 完整含 Ada')
  eq(view.search('zzz'), 0, '无命中')
})

test('搜索大小写不敏感', () => {
  const { view } = mount('{"Name":"ADA"}')
  eq(view.search('name'), 1)
  eq(view.search('ada'), 1)
})

test('搜索能命中折叠分支里的内容', () => {
  const { view } = mount('{"L1":{"L2":{"L3":{"buried":"treasure"}}}}')
  eq(view.search('buried'), 1, '折叠层里的键也应搜到')
  eq(view.search('treasure'), 1, '折叠层里的值也应搜到')
})

test('搜索命中后自动展开并写入高亮', () => {
  const { view, container } = mount(
    '{"L1":{"L2":{"L3":{"buried":"treasure"}}}}',
  )
  eq(view.search('buried'), 1)
  view.step(1)

  const marks = container.querySelectorAll('mark.hit')
  ok(marks.length > 0, '应写入 <mark> 高亮')
  eq(marks[0].textContent, 'buried', '高亮文本应是命中的片段')
  ok(container.querySelector('mark.hit.is-current'), '应有一个当前命中')
  ok(container.querySelector('[data-path="$.L1.L2.L3.buried"]'), '祖先应被展开')
})

test('高亮标记出现在值上', () => {
  const { view, container } = mount('{"k":"hello world"}')
  view.search('world')
  view.step(1)
  const mark = container.querySelector('.node-value mark.hit')
  ok(mark, '值元素里应有高亮')
  eq(mark.textContent, 'world')
})

test('同一文本内多处命中都被高亮', () => {
  const { view, container } = mount('{"k":"aXaXa"}')
  view.search('a')
  view.step(1)
  const marks = container.querySelectorAll('.node-value mark.hit')
  eq(marks.length, 3, '三个 a 都应高亮')
})

test('step 循环遍历所有命中', () => {
  const { view } = mount('{"a1":"x","a2":"x","a3":"x"}')
  eq(view.search('a'), 3)
  eq(view.step(1), 0, '第一次到索引 0')
  eq(view.step(1), 1)
  eq(view.step(1), 2)
  eq(view.step(1), 0, '应回绕到开头')
  eq(view.step(-1), 2, '反向应回绕到末尾')
})

test('step 在无命中时返回 null', () => {
  const { view } = mount('{"a":1}')
  view.search('zzz')
  eq(view.step(1), null)
})

test('切换命中时只有一个 is-current', () => {
  const { view, container } = mount('{"a1":"x","a2":"x"}')
  view.search('a')
  view.step(1)
  view.step(1)
  eq(
    container.querySelectorAll('mark.hit.is-current').length,
    1,
    '当前命中应唯一',
  )
})

test('clearSearch 清掉所有高亮并复原文本', () => {
  const { view, container } = mount('{"key":"value"}')
  view.search('val')
  view.step(1)
  ok(container.querySelector('mark.hit'), '前提：应有高亮')

  view.clearSearch()
  eq(container.querySelectorAll('mark.hit').length, 0, '高亮应清空')
  eq(
    container.querySelector('.node-value').textContent,
    '"value"',
    '文本应完整复原',
  )
  eq(view.matches.length, 0, 'matches 应清空')
})

test('重新搜索会先清掉上一次的高亮', () => {
  const { view, container } = mount('{"alpha":"beta"}')
  view.search('alpha')
  view.step(1)
  view.search('beta')
  view.step(1)
  const marks = [...container.querySelectorAll('mark.hit')].map(
    (m) => m.textContent,
  )
  eq(JSON.stringify(marks), JSON.stringify(['beta']), '只应剩新一轮的高亮')
})

test('搜索数字与布尔值', () => {
  const { view } = mount('{"n":12345,"b":true,"z":null}')
  eq(view.search('234'), 1, '数字字面量')
  eq(view.search('true'), 1, '布尔')
  eq(view.search('null'), 1, 'null')
})

test('搜索超长数组里靠后的元素也能定位', () => {
  const big = JSON.stringify({
    items: Array.from({ length: 500 }, (_, i) => `v${i}`),
  })
  const { view, container } = mount(big)
  eq(view.search('v499'), 1)
  view.step(1)
  ok(
    container.querySelector('[data-path="$.items[499]"]'),
    '第 499 项应被加载出来',
  )
  ok(container.querySelector('mark.hit.is-current'), '应高亮到该项')
})

test('搜索空白串视为无查询', () => {
  const { view } = mount('{"a":1}')
  eq(view.search('   '), 0)
  eq(view.search(''), 0)
})

/* ══ 复制路径回调 ═══════════════════════════════════ */

test('点击复制按钮回传该行路径', () => {
  const container = window.document.createElement('div')
  window.document.body.appendChild(container)
  let got = null
  const view = new TreeView(container, {
    onCopyPath: (p) => {
      got = p
    },
  })
  view.render(parse('{"users":[{"name":"Ada"}]}').value)

  container.querySelector('[data-path="$.users[0]"] .copy-path').click()
  eq(got, '$.users[0]')
})

test('点击箭头切换折叠状态', () => {
  const { container } = mount('{"a":{"b":1}}')
  const node = container.querySelector('[data-path="$.a"]')
  eq(node.classList.contains('is-collapsed'), false)
  node.querySelector('.twisty').click()
  eq(node.classList.contains('is-collapsed'), true, '点击应折叠')
  node.querySelector('.twisty').click()
  eq(node.classList.contains('is-collapsed'), false, '再点应展开')
})

/* ══ 重渲染 ═════════════════════════════════════════ */

test('重复 render 不会累积旧内容', () => {
  const { view, container } = mount('{"a":1}')
  view.render(parse('{"b":2,"c":3}').value)
  eq(rootNodes(container).length, 1, '仍应只有一个根节点')
  const keys = [...container.querySelectorAll('.node-key')].map(
    (n) => n.textContent,
  )
  eq(JSON.stringify(keys), JSON.stringify(['"b"', '"c"']), '应只剩新数据')
})

test('render 会重置搜索状态', () => {
  const { view, container } = mount('{"a":"x"}')
  view.search('x')
  view.step(1)
  view.render(parse('{"b":"y"}').value)
  eq(view.matches.length, 0, 'matches 应重置')
  eq(container.querySelectorAll('mark.hit').length, 0, '不应残留高亮')
})

/* ══ 边界 ═══════════════════════════════════════════ */

test('顶层标量可渲染', () => {
  for (const src of ['42', '"hi"', 'true', 'null']) {
    const { container } = mount(src)
    eq(rootNodes(container).length, 1, `${src} 应渲染出一行`)
    ok(container.querySelector('.node-value'), `${src} 应有值元素`)
  }
})

test('空对象/空数组作为根可渲染', () => {
  for (const src of ['{}', '[]']) {
    const { container } = mount(src)
    eq(rootNodes(container).length, 1, `${src} 应渲染`)
    eq(container.querySelectorAll('.twisty').length, 0, `${src} 不该有箭头`)
  }
})

test('含特殊字符的键不破坏 data-path 查询', () => {
  const { container } = mount('{"a.b":{"c[0]":1},"":2}')
  ok(container.querySelector('[data-path=\'$["a.b"]\']'), '带点的键')
  ok(container.querySelector('[data-path=\'$[""]\']'), '空键')
})

test('重复键各自独立成行', () => {
  const { container } = mount('{"dup":1,"dup":2}')
  const keys = [...container.querySelectorAll('.node-key')].map(
    (n) => n.textContent,
  )
  eq(keys.length, 2, '两行都应渲染')
  const values = [...container.querySelectorAll('.node-value')].map(
    (n) => n.textContent,
  )
  eq(JSON.stringify(values), JSON.stringify(['1', '2']))
})

/* ══ 汇总 ═══════════════════════════════════════════ */

console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项`)
if (failures.length) {
  console.log('')
  for (const f of failures) console.log(`✗ ${f.name}\n    ${f.message}\n`)
  process.exit(1)
}
console.log('全部通过 ✓\n')
