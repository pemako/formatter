/**
 * src/lib/diff.js 的测试。
 *
 * 重点覆盖三处容易出错的地方：
 *   1. format 与 changed 的分界 —— 尤其大整数不能被 Number() 判成相同
 *   2. 对象键序合并 —— 删掉的键要留在原位，重复键不能被合并掉
 *   3. 数组三级策略 —— 主键配对 / LCS / 超预算降级，各走对应分支
 */
import { describe } from 'vitest'
import { test, eq, ok } from './helpers.js'
import { parse } from '../src/lib/parser.js'
import { parse as parseYaml } from '../src/lib/yaml.js'
import {
  diff,
  identical,
  unified,
  sideBySide,
  diffOnlyRows,
} from '../src/lib/diff.js'

const p = (s) => parse(s).value
const y = (s) => parseYaml(s).value

/** 跑一次 diff，只取汇总，方便断言。 */
const sum = (a, b) => diff(p(a), p(b)).summary
/** 状态串：把某个对象的 entries 压成 "key:status" 便于断言。 */
const statuses = (tree) =>
  tree.entries.map((e) => `${e.key}:${e.value._diff.status}`).join(' ')

describe('标量', () => {
  test('相同的值判 same', () => {
    eq(sum('{"a":1}', '{"a":1}'), {
      added: 0,
      removed: 0,
      changed: 0,
      format: 0,
      total: 0,
    })
  })

  test('不同的值判 changed', () => {
    eq(sum('{"a":1}', '{"a":2}').changed, 1)
  })

  test('字符串变化判 changed', () => {
    eq(sum('{"a":"x"}', '{"a":"y"}').changed, 1)
  })

  test('布尔变化判 changed', () => {
    eq(sum('{"a":true}', '{"a":false}').changed, 1)
  })

  test('null 恒等', () => {
    eq(sum('{"a":null}', '{"a":null}').total, 0)
  })

  test('类型变化判 changed', () => {
    eq(sum('{"a":"1"}', '{"a":1}').changed, 1)
    eq(sum('{"a":1}', '{"a":null}').changed, 1)
    eq(sum('{"a":{}}', '{"a":[]}').changed, 1)
  })

  test('对象换成数组不往下递归', () => {
    // 整体算一处改动，不该把内部的键也算进去
    eq(sum('{"a":{"x":1,"y":2}}', '{"a":[1,2]}').total, 1)
  })
})

describe('数字写法（format 与 changed 的分界）', () => {
  test('1.0 与 1 是写法不同', () => {
    eq(sum('{"a":1.0}', '{"a":1}').format, 1)
  })

  test('1e3 与 1000 是写法不同', () => {
    eq(sum('{"a":1e3}', '{"a":1000}').format, 1)
  })

  test('0.10 与 0.1 是写法不同', () => {
    eq(sum('{"a":0.10}', '{"a":0.1}').format, 1)
  })

  test('YAML 的数字字面量在解析时已归一化，跨格式比不会产生 format 噪音', () => {
    // YAML 允许 +1 和 0x10 这些 JSON 不允许的写法，但 yaml.js 解析时
    // 就把它们归一化成 1 和 16 了，所以到 diff 这一层已经没有写法差异。
    eq(diff(y('a: +1'), p('{"a":1}')).summary.total, 0)
    eq(diff(y('a: 0x10'), p('{"a":16}')).summary.total, 0)
  })

  test('超出双精度的整数必须判 changed 而不是 format', () => {
    // Number() 会把这两个都变成 9007199254740992，靠 BigInt 才能区分。
    // 这是保留原始字面量换来的能力，基于 JSON.parse 的 diff 会漏报。
    const s = sum('{"a":9007199254740993}', '{"a":9007199254740992}')
    eq(s.changed, 1, '应判为值不同')
    eq(s.format, 0, '不该判为写法不同')
  })

  test('相同的大整数不会被 BigInt 路径误判', () => {
    eq(sum('{"a":9007199254740993}', '{"a":9007199254740993}').total, 0)
  })

  test('小数写法不同但值相同判 format', () => {
    // 带小数点走 Number 比较，浮点本来就没法精确比，这一层到此为止
    eq(sum('{"a":9007199254740993.0}', '{"a":9007199254740992.0}').format, 1)
  })

  test('极大整数不会因超出 Number 精度而误判相同', () => {
    const s = sum(
      '{"a":123456789012345678901234567890}',
      '{"a":123456789012345678901234567891}',
    )
    eq(s.changed, 1)
  })
})

describe('对象', () => {
  test('新增键', () => {
    const s = sum('{"a":1}', '{"a":1,"b":2}')
    eq(s.added, 1)
    eq(s.total, 1)
  })

  test('删除键', () => {
    const s = sum('{"a":1,"b":2}', '{"a":1}')
    eq(s.removed, 1)
  })

  test('键序不同只算 format，不算值变化', () => {
    const s = sum('{"a":1,"b":2}', '{"b":2,"a":1}')
    eq(s.format, 1)
    eq(s.changed, 0)
    eq(s.added, 0)
    eq(s.removed, 0)
  })

  test('键序相同则不产生 format', () => {
    eq(sum('{"a":1,"b":2}', '{"a":1,"b":2}').total, 0)
  })

  test('整块新增的子树只算一处差异', () => {
    eq(sum('{}', '{"o":{"x":1,"y":2,"z":3}}').total, 1)
  })

  test('整块删除的子树只算一处差异', () => {
    eq(sum('{"o":{"x":1,"y":2,"z":3}}', '{}').total, 1)
  })

  test('删掉的键留在原来的位置附近', () => {
    // 而不是被扫到对象末尾 —— 那样读 diff 时对不上原文
    const r = diff(p('{"a":1,"gone":2,"c":3}'), p('{"a":1,"c":3}'))
    eq(
      r.tree.entries.map((e) => e.key),
      ['a', 'gone', 'c'],
    )
    eq(statuses(r.tree), 'a:same gone:removed c:same')
  })

  test('嵌套差异会向上传播 hasDiff', () => {
    const r = diff(p('{"o":{"deep":{"x":1}}}'), p('{"o":{"deep":{"x":2}}}'))
    ok(r.tree._diff.hasDiff, '根应标记有差异')
    ok(r.tree.entries[0].value._diff.hasDiff, 'o 应标记有差异')
    // 但 o 自身的判定仍是 same —— 变的是它的后代
    eq(r.tree.entries[0].value._diff.status, 'same')
  })

  test('重复键不会被合并，按出现顺序配对', () => {
    const r = diff(p('{"a":1,"a":2}'), p('{"a":1,"a":9}'))
    eq(r.tree.entries.length, 2, '两个同名键都要保留')
    eq(statuses(r.tree), 'a:same a:changed')
  })

  test('重复键数量不同时算增删', () => {
    const r = diff(p('{"a":1}'), p('{"a":1,"a":2}'))
    eq(r.summary.added, 1)
  })

  test('空对象相同', () => {
    eq(sum('{}', '{}').total, 0)
  })
})

describe('数组：按主键配对', () => {
  const A = '[{"id":1,"v":"a"},{"id":2,"v":"b"}]'

  test('中间插入一条记录不会让后面全部标成改动', () => {
    const s = sum(A, '[{"id":1,"v":"a"},{"id":3,"v":"c"},{"id":2,"v":"b"}]')
    eq(s.added, 1)
    eq(s.changed, 0, '已有记录不该被判为改动')
  })

  test('改一条记录的字段', () => {
    const s = sum(A, '[{"id":1,"v":"a"},{"id":2,"v":"XX"}]')
    eq(s.changed, 1)
    eq(s.added, 0)
    eq(s.removed, 0)
  })

  test('删一条记录', () => {
    eq(sum(A, '[{"id":2,"v":"b"}]').removed, 1)
  })

  test('记录顺序调换但内容不变 —— 按主键配对后无差异', () => {
    eq(sum(A, '[{"id":2,"v":"b"},{"id":1,"v":"a"}]').total, 0)
  })

  test('主键字段名不硬编码，领域字段也能用', () => {
    const s = sum(
      '[{"sku":"X1","n":1},{"sku":"X2","n":2}]',
      '[{"sku":"X2","n":2},{"sku":"X1","n":1}]',
    )
    eq(s.total, 0, '按 sku 配对后应无差异')
  })

  test('主键值重复时不能当主键用', () => {
    // id 在 A 里重复，退回 LCS；这里两侧完全相同所以仍应无差异
    eq(sum('[{"id":1},{"id":1}]', '[{"id":1},{"id":1}]').total, 0)
  })

  test('元素不全是对象时不走主键配对', () => {
    eq(sum('[{"id":1},5]', '[{"id":1},5]').total, 0)
  })
})

describe('数组：LCS 对齐', () => {
  test('中间插入一个标量', () => {
    const s = sum('[1,2,3]', '[1,9,2,3]')
    eq(s.added, 1)
    eq(s.changed, 0, '插入不该让后续元素错位判成改动')
  })

  test('删除中间一个标量', () => {
    const s = sum('[1,2,3]', '[1,3]')
    eq(s.removed, 1)
    eq(s.changed, 0)
  })

  test('末尾追加', () => {
    eq(sum('[1,2]', '[1,2,3]').added, 1)
  })

  test('完全不同的数组', () => {
    const s = sum('[1,2]', '[8,9]')
    eq(s.added + s.removed, 4)
  })

  test('写法不同但值相同的元素能配上对', () => {
    // 1.0 与 1 语义相同，应配对后判 format，而不是一增一删
    const s = sum('[1.0,2]', '[1,2]')
    eq(s.format, 1)
    eq(s.added, 0)
    eq(s.removed, 0)
  })

  test('元素键序不同能配上对', () => {
    const s = sum('[{"a":1,"b":2}]', '[{"b":2,"a":1}]')
    eq(s.added, 0)
    eq(s.removed, 0)
    eq(s.format, 1, '只是键序不同')
  })

  test('空数组与非空', () => {
    eq(sum('[]', '[1,2]').added, 2)
    eq(sum('[1,2]', '[]').removed, 2)
  })

  test('两个空数组', () => {
    eq(sum('[]', '[]').total, 0)
  })
})

describe('数组：超预算降级', () => {
  test('超过 LCS 预算时按下标比并如实标记', () => {
    // 预算是 4M 单元，2500×2500 = 6.25M 超了。
    // 用标量元素：主键配对要求元素全是对象，标量必然走 LCS/降级这条路。
    const items = Array.from({ length: 2500 }, (_, i) => i).join(',')
    const r = diff(p(`[${items}]`), p(`[${items}]`))
    eq(r.degraded.length, 1, '应记下降级的数组路径')
    eq(r.summary.total, 0, '按下标比，两侧相同仍应无差异')
  })

  test('降级路径记的是数组自身的位置', () => {
    const items = Array.from({ length: 2100 }, (_, i) => i).join(',')
    const r = diff(p(`{"list":[${items}]}`), p(`{"list":[${items}]}`))
    eq(r.degraded, [['list']])
  })

  test('元素有唯一主键时走主键配对，不受 LCS 预算限制', () => {
    // 主键配对是 O(n)，所以再大的记录列表也不会降级 —— 这正是它的价值
    const mk = (n) =>
      '[' +
      Array.from({ length: n }, (_, i) => `{"id":${i},"v":${i}}`).join(',') +
      ']'
    const r = diff(p(mk(3000)), p(mk(3000)))
    eq(r.degraded.length, 0, '主键配对不该降级')
    eq(r.summary.total, 0)
  })

  test('预算内的大数组不降级', () => {
    const n = 300
    const items = Array.from({ length: n }, (_, i) => i).join(',')
    const r = diff(p(`[${items}]`), p(`[${items}]`))
    eq(r.degraded.length, 0)
  })
})

describe('跨格式（JSON ↔ YAML）', () => {
  test('等价的 JSON 与 YAML 无差异', () => {
    const r = diff(
      p('{"a":1,"b":[1,2],"c":{"d":"x"}}'),
      y('a: 1\nb: [1, 2]\nc:\n  d: x\n'),
    )
    eq(r.summary.total, 0)
  })

  test('YAML 的值改了照样能发现', () => {
    const r = diff(p('{"a":1}'), y('a: 2\n'))
    eq(r.summary.changed, 1)
  })

  test('YAML 块标量与 JSON 字符串等价', () => {
    const r = diff(p('{"s":"hello\\n"}'), y('s: |\n  hello\n'))
    eq(r.summary.total, 0)
  })

  test('YAML 里 yes 是字符串（1.2 核心 schema），与 true 不同', () => {
    const r = diff(p('{"a":true}'), y('a: yes\n'))
    eq(r.summary.changed, 1)
  })
})

describe('diffPaths（供跳转用）', () => {
  test('按文档顺序给出有差异的路径', () => {
    const r = diff(
      p('{"a":1,"b":{"x":1},"c":3}'),
      p('{"a":9,"b":{"x":2},"c":3}'),
    )
    eq(r.diffPaths, [['a'], ['b', 'x']])
  })

  test('数组下标进入路径', () => {
    const r = diff(p('{"l":[1,2,3]}'), p('{"l":[1,9,3]}'))
    eq(r.diffPaths.length, 2, '一增一删或一处改动')
    ok(
      r.diffPaths.every((path) => path[0] === 'l'),
      '路径都应在 l 下',
    )
  })

  test('无差异时为空', () => {
    eq(diff(p('{"a":1}'), p('{"a":1}')).diffPaths, [])
  })

  test('路径能走到合并树上的对应节点', () => {
    // 跳转靠 tree.reveal(path)，所以路径必须能在合并树里走通
    const r = diff(p('{"o":{"gone":1}}'), p('{"o":{"new":2}}'))
    for (const path of r.diffPaths) {
      let node = r.tree
      for (const seg of path) {
        node =
          typeof seg === 'number'
            ? node.items[seg]
            : node.entries.find((e) => e.key === seg).value
        ok(node, `路径 ${JSON.stringify(path)} 应可走通`)
      }
      ok(node._diff.status !== 'same', '路径终点应确实有差异')
    }
  })
})

describe('合并树可被 tree.js 渲染', () => {
  test('仍是合法的节点树', () => {
    const r = diff(p('{"a":1,"b":[1,2]}'), p('{"a":2,"b":[1,3]}'))
    const walk = (n) => {
      ok(n.t, '每个节点都要有类型')
      ok(n._diff, '每个节点都要有 _diff 标注')
      ok(typeof n._diff.hasDiff === 'boolean')
      if (n.t === 'object') n.entries.forEach((e) => walk(e.value))
      else if (n.t === 'array') n.items.forEach(walk)
    }
    walk(r.tree)
  })

  test('不改动输入的节点树', () => {
    const a = p('{"a":1}')
    const b = p('{"a":2}')
    diff(a, b)
    ok(!a._diff, 'A 侧不该被挂上 _diff')
    ok(!b._diff, 'B 侧不该被挂上 _diff')
    ok(!a.entries[0].value._diff, '深层也不该被污染')
  })

  test('changed 的标量两侧值都留着，供渲染「旧 → 新」', () => {
    const r = diff(p('{"a":1}'), p('{"a":2}'))
    const d = r.tree.entries[0].value._diff
    eq(d.a.raw, '1')
    eq(d.b.raw, '2')
  })
})

describe('identical', () => {
  test('完全一致', () => {
    ok(identical(p('{"a":1}'), p('{"a":1}')))
  })

  test('写法不同就不算一致', () => {
    ok(!identical(p('{"a":1.0}'), p('{"a":1}')))
  })

  test('键序不同就不算一致', () => {
    ok(!identical(p('{"a":1,"b":2}'), p('{"b":2,"a":1}')))
  })
})

describe('根节点', () => {
  test('根是标量', () => {
    eq(sum('1', '2').changed, 1)
  })

  test('根类型变化', () => {
    eq(sum('{}', '[]').changed, 1)
  })

  test('根是数组', () => {
    eq(sum('[1,2]', '[1,3]').total, 2)
  })
})

describe('unified：统一 diff 文本', () => {
  const lines = (a, b, opts) => unified(diff(p(a), p(b)).tree, opts).plain
  const text = (a, b) => lines(a, b).join('\n')

  test('三份数组等长且一一对应', () => {
    const u = unified(diff(p('{"a":1,"b":2}'), p('{"a":9,"c":3}')).tree)
    eq(u.html.length, u.plain.length)
    eq(u.marks.length, u.plain.length)
  })

  test('未变的行以空格开头', () => {
    const out = lines('{"a":1}', '{"a":1}')
    ok(
      out.every((l) => l.startsWith('  ')),
      `全部应是未变行：\n${out.join('\n')}`,
    )
  })

  test('值变化拆成 -/+ 一对', () => {
    eq(
      text('{"v":"1.0.0"}', '{"v":"1.1.0"}'),
      '  {\n-   "v": "1.0.0"\n+   "v": "1.1.0"\n  }',
    )
  })

  test('仅写法不同用一行 ~ 写清 旧 → 新', () => {
    eq(text('{"r":4.8}', '{"r":4.80}'), '  {\n~   "r": 4.8 → 4.80\n  }')
  })

  test('新增的键整块标 +', () => {
    const out = lines('{}', '{"o":{"x":1,"y":2}}')
    const plus = out.filter((l) => l.startsWith('+'))
    eq(plus.length, 4, `对象的四行都该标 +：\n${out.join('\n')}`)
  })

  test('删除的键整块标 -', () => {
    const out = lines('{"o":{"x":1}}', '{}')
    ok(
      out.filter((l) => l.startsWith('-')).length === 3,
      `应有三行标 -：\n${out.join('\n')}`,
    )
  })

  test('键序不同只标开括号那一行，闭括号不标', () => {
    const out = lines('{"o":{"a":1,"b":2}}', '{"o":{"b":2,"a":1}}')
    const marked = out.filter((l) => l.startsWith('~'))
    eq(marked.length, 1, `只该标一行：\n${out.join('\n')}`)
    ok(marked[0].includes('"o"'), '标的应是 o 的开括号那行')
  })

  test('类型变化时两侧各整块渲染一次', () => {
    const out = lines('{"a":{"x":1}}', '{"a":[1]}')
    ok(
      out.some((l) => l.startsWith('-') && l.includes('{')),
      '应有 - 的对象',
    )
    ok(
      out.some((l) => l.startsWith('+') && l.includes('[')),
      '应有 + 的数组',
    )
  })

  test('逗号只在同级最后一项之后省略', () => {
    const out = lines('{"a":1,"b":2}', '{"a":1,"b":2}')
    ok(out[1].endsWith(','), `第一项应有逗号：${out[1]}`)
    ok(!out[2].endsWith(','), `最后一项不该有逗号：${out[2]}`)
  })

  test('空对象与空数组写在一行', () => {
    eq(
      text('{"e":{},"f":[]}', '{"e":{},"f":[]}'),
      '  {\n    "e": {},\n    "f": []\n  }',
    )
  })

  test('缩进可配', () => {
    const out = lines('{"a":{"b":1}}', '{"a":{"b":1}}', { indent: '\t' })
    ok(out[2].startsWith('  \t\t'), `应用 Tab 缩进：${JSON.stringify(out[2])}`)
  })

  test('html 每行都是块级元素并带状态类', () => {
    const u = unified(diff(p('{"a":1,"b":2}'), p('{"a":9}')).tree)
    ok(
      u.html.every((h) => h.startsWith('<span class="dl dl-')),
      '每行都要包一层带状态类的块级元素',
    )
    ok(
      u.html.some((h) => h.includes('dl-del')),
      '应有删除行',
    )
    ok(
      u.html.some((h) => h.includes('dl-add')),
      '应有新增行',
    )
    ok(
      u.html.some((h) => h.includes('dl-same')),
      '应有未变行',
    )
  })

  test('html 里的内容被转义', () => {
    const u = unified(diff(p('{"a":"<script>"}'), p('{"a":"x"}')).tree)
    const joined = u.html.join('')
    ok(!joined.includes('<script>'), '尖括号必须转义')
    ok(joined.includes('&lt;script&gt;'), '应转义成实体')
  })

  test('marks 与行首字符一致', () => {
    const u = unified(diff(p('{"a":1,"b":2,"c":3}'), p('{"a":9,"b":2}')).tree)
    u.plain.forEach((l, i) => {
      eq(l[0], u.marks[i], `第 ${i} 行标记应一致：${l}`)
    })
  })

  test('两侧完全相同时没有任何标记行', () => {
    const u = unified(
      diff(p('{"a":[1,2],"b":{"c":3}}'), p('{"a":[1,2],"b":{"c":3}}')).tree,
    )
    eq(u.marks.filter((m) => m !== ' ').length, 0, '无差异时不该有标记行')
  })

  test('根是数组也能渲染', () => {
    eq(text('[1,2]', '[1,3]'), '  [\n    1,\n-   2\n+   3\n  ]')
  })

  test('根是标量也能渲染', () => {
    eq(text('1', '2'), '- 1\n+ 2')
  })

  test('差异行数与 summary 对得上', () => {
    const r = diff(p('{"a":1,"gone":2}'), p('{"a":9,"fresh":3}'))
    const u = unified(r.tree)
    // 一处改动 = 一对 -/+，一处新增 = 一行 +，一处删除 = 一行 -
    eq(u.marks.filter((m) => m === '-').length, 2)
    eq(u.marks.filter((m) => m === '+').length, 2)
    eq(r.summary.total, 3)
  })
})

describe('diffOnlyRows：只看差异', () => {
  const marksOf = (a, b) => unified(diff(p(a), p(b)).tree).marks

  test('无差异时不保留任何实行', () => {
    const rows = diffOnlyRows(marksOf('{"a":1}', '{"a":1}'))
    eq(rows.filter((i) => i >= 0).length, 0, '完全相同时没有要看的行')
  })

  test('差异行连同上下文一起保留', () => {
    const marks = ' '
      .repeat(20)
      .split('')
      .map(() => ' ')
    marks[10] = '+'
    const rows = diffOnlyRows(marks, 3).filter((i) => i >= 0)
    eq(rows, [7, 8, 9, 10, 11, 12, 13])
  })

  test('折叠处插一个占位行', () => {
    const marks = new Array(40).fill(' ')
    marks[5] = '+'
    marks[35] = '-'
    const rows = diffOnlyRows(marks, 2)
    eq(rows.filter((i) => i === -1).length, 3, '首、中、尾各一处折叠')
    ok(rows.indexOf(-1) === 0, '开头就有折叠')
  })

  test('相邻差异不会重复保留同一行', () => {
    const marks = new Array(10).fill(' ')
    marks[4] = '-'
    marks[5] = '+'
    const rows = diffOnlyRows(marks, 2).filter((i) => i >= 0)
    eq(new Set(rows).size, rows.length, '不应有重复下标')
    eq(rows, [2, 3, 4, 5, 6, 7])
  })

  test('上下文默认 3 行', () => {
    const marks = new Array(20).fill(' ')
    marks[10] = '~'
    eq(diffOnlyRows(marks).filter((i) => i >= 0).length, 7)
  })

  test('差异贴着首尾时不越界', () => {
    const marks = [' ', ' ', ' ']
    marks[0] = '+'
    marks[2] = '-'
    const rows = diffOnlyRows(marks, 3).filter((i) => i >= 0)
    eq(rows, [0, 1, 2])
  })
})

describe('unified：逗号按各自那一侧算', () => {
  const text = (a, b) => unified(diff(p(a), p(b)).tree).plain.join('\n')

  test('删掉的末项在 A 里本是最后一项，不该跟逗号', () => {
    // 合并序列是 [1, -2, +3]，-2 在合并序列里不是最后一项，
    // 但在 A（[1,2]）里是 —— 逗号要按 A 算
    eq(text('[1,2]', '[1,3]'), '  [\n    1,\n-   2\n+   3\n  ]')
  })

  test('新增的末项在 B 里是最后一项，也不该跟逗号', () => {
    eq(text('{"a":1}', '{"a":1,"b":2}'), '  {\n    "a": 1,\n+   "b": 2\n  }')
  })

  test('删掉中间项时前后逗号仍然对', () => {
    // LCS 会把 3 配上对，所以它是未变的上下文行而不是新增
    eq(text('[1,2,3]', '[1,3]'), '  [\n    1,\n-   2,\n    3\n  ]')
  })

  test('未变的末项后面跟着新增项时按 B 算', () => {
    // B 里 "a" 后面还有 "b"，所以 "a" 要跟逗号
    const out = text('{"a":1}', '{"a":1,"b":2}').split('\n')
    ok(out[1].endsWith(','), `"a" 应跟逗号：${out[1]}`)
  })

  test('整块删除的子树内部逗号自洽', () => {
    eq(
      text('{"o":{"x":1,"y":2}}', '{}'),
      '  {\n-   "o": {\n-     "x": 1,\n-     "y": 2\n-   }\n  }',
    )
  })
})

describe('sideBySide：分栏 diff', () => {
  const sbs = (a, b) => sideBySide(diff(p(a), p(b)).tree)
  /** 把某一行拆成 [左, 右] 两列（纯文本形式用 | 分隔）。 */
  const cols = (line) => line.split(' | ').map((c) => c.trim())

  test('四份数组等长', () => {
    const s = sbs('{"a":1,"b":2}', '{"a":9,"c":3}')
    eq(s.html.length, s.plain.length)
    eq(s.marks.length, s.plain.length)
  })

  test('值变化压成一行，左旧右新', () => {
    const s = sbs('{"v":"1.0.0"}', '{"v":"1.1.0"}')
    const row = s.plain.find((l) => l.includes('1.0.0'))
    const [left, right] = cols(row)
    ok(left.startsWith('-'), `左列应是删除侧：${left}`)
    ok(left.includes('1.0.0'), `左列应是旧值：${left}`)
    ok(right.startsWith('+'), `右列应是新增侧：${right}`)
    ok(right.includes('1.1.0'), `右列应是新值：${right}`)
  })

  test('值变化在分栏里比统一视图少一行', () => {
    const tree = diff(p('{"v":1}'), p('{"v":2}')).tree
    eq(unified(tree).plain.length - sideBySide(tree).plain.length, 1)
  })

  test('仅写法不同两侧各显示自己的字面量，不用箭头', () => {
    const s = sbs('{"r":4.8}', '{"r":4.80}')
    const row = s.plain.find((l) => l.includes('4.8'))
    const [left, right] = cols(row)
    ok(left.includes('4.8') && !left.includes('4.80'), `左列：${left}`)
    ok(right.includes('4.80'), `右列：${right}`)
    ok(!row.includes('→'), '分栏不该出现箭头，那是统一视图的写法')
  })

  test('只在一侧的内容，另一侧留空格子', () => {
    const s = sbs('{"a":1}', '{"a":1,"b":2}')
    const row = s.plain.find((l) => l.includes('"b"'))
    const [left, right] = cols(row)
    eq(left, '', '左列应为空')
    ok(right.includes('"b"'), `右列应有新增的键：${right}`)
    // 空格子要真的有元素，否则那一列会塌
    ok(
      s.html.some((h) => h.includes('dc-none')),
      'html 里应有空格子元素',
    )
  })

  test('未变的行两列内容相同', () => {
    const s = sbs('{"a":1,"b":2}', '{"a":1,"b":9}')
    const row = s.plain.find((l) => l.includes('"a"'))
    const [left, right] = cols(row)
    eq(left, right)
  })

  test('每行都是两个格子', () => {
    const s = sbs('{"a":1,"gone":2}', '{"a":9,"fresh":3}')
    for (const h of s.html) {
      eq((h.match(/class="dc /g) || []).length, 2, `每行应恰好两个格子：${h}`)
    }
  })

  test('行的类名带上这一行的性质', () => {
    const s = sbs('{"a":1,"gone":2}', '{"a":9,"fresh":3}')
    const kinds = new Set(
      s.html.map((h) => (h.match(/dr-(\w+)/) || [])[1]).filter(Boolean),
    )
    ok(kinds.has('same'), '应有未变行')
    ok(kinds.has('changed'), '应有改动行')
    ok(kinds.has('added'), '应有新增行')
    ok(kinds.has('removed'), '应有删除行')
  })

  test('类型变化时两侧行数不等，少的那侧补空格子', () => {
    // 对象三行 vs 数组三行，这里故意让行数不同
    const s = sbs('{"a":{"x":1,"y":2}}', '{"a":[1]}')
    ok(
      s.html.some((h) => h.includes('dc-none')),
      '行数不等时应出现空格子',
    )
    // 每一行仍然是两个格子，列不会错位
    for (const h of s.html) {
      eq((h.match(/class="dc /g) || []).length, 2)
    }
  })

  test('jumps 与统一视图、summary 三者数量一致', () => {
    const r = diff(
      p('{"a":1,"gone":2,"o":{"x":1,"y":2}}'),
      p('{"a":9,"fresh":3,"o":{"y":2,"x":1}}'),
    )
    eq(sideBySide(r.tree).jumps.length, r.summary.total)
    eq(unified(r.tree).jumps.length, r.summary.total)
  })

  test('width 是单列最长多少个字符', () => {
    const s = sbs('{"a":1}', '{"a":1}')
    const longest = Math.max(
      ...s.plain.map((l) => cols(l)[0].replace(/^[-+~]\s*/, '').length),
    )
    ok(s.width >= longest, `width ${s.width} 应不小于最长行 ${longest}`)
    ok(s.width > 0)
  })

  test('纯文本两列按列宽对齐', () => {
    const s = sbs('{"a":1,"bbbbbbbbbb":2}', '{"a":9,"bbbbbbbbbb":2}')
    const at = s.plain.map((l) => l.indexOf(' | '))
    eq(new Set(at).size, 1, `分隔位置应一致：${JSON.stringify(at)}`)
  })

  test('内容被转义', () => {
    const s = sbs('{"a":"<b>"}', '{"a":"x"}')
    const joined = s.html.join('')
    ok(!joined.includes('<b>'), '尖括号必须转义')
    ok(joined.includes('&lt;b&gt;'))
  })

  test('两侧完全相同时没有差异行', () => {
    const s = sbs('{"a":[1,2],"b":{"c":3}}', '{"a":[1,2],"b":{"c":3}}')
    eq(s.jumps.length, 0)
    eq(s.marks.filter((m) => m !== ' ').length, 0, '无差异时不该有标记行')
  })

  test('只看差异的过滤对分栏同样有效', () => {
    const mk = (hit) =>
      '{' +
      Array.from(
        { length: 60 },
        (_, i) => `"k${i}":${i === 30 && hit ? 99 : i}`,
      ).join(',') +
      '}'
    const s = sbs(mk(false), mk(true))
    const rows = diffOnlyRows(s.marks).filter((i) => i >= 0)
    ok(
      rows.length < s.plain.length / 4,
      `应大幅缩减：${s.plain.length} → ${rows.length}`,
    )
  })

  test('缩进可配', () => {
    const s = sideBySide(diff(p('{"a":{"b":1}}'), p('{"a":{"b":1}}')).tree, {
      indent: '\t',
    })
    ok(
      s.plain.some((l) => l.includes('\t\t')),
      '应用 Tab 缩进',
    )
  })
})
