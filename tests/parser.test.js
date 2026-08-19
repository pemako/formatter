/**
 * parser.js 与 formatter.js 的测试：解析、序列化、错误定位、统计。
 */
import { test, eq, ok } from './helpers.js'
import { parse, JsonError } from '../src/lib/parser.js'
import { serialize, stats } from '../src/lib/formatter.js'

/**
 * 断言解析失败，返回抛出的 JsonError 以便继续检查行列。
 *
 * 注意这个 throws 收的是「JSON 文本」而不是函数 —— 与 helpers.js 里那个
 * 通用版签名不同，本文件几十处调用都依赖这个形式，所以保留在本地。
 */
function throws(text, options) {
  try {
    parse(text, options)
  } catch (err) {
    ok(
      err instanceof JsonError,
      `期望 JsonError，实际是 ${err.name}: ${err.message}`,
    )
    return err
  }
  throw new Error(`期望解析失败，但成功了：${text}`)
}

/** 严格解析后用 2 空格格式化。 */
const fmt = (text, opts) =>
  serialize(parse(text).value, Object.assign({ indent: '  ' }, opts))
const min = (text) => serialize(parse(text).value, { indent: '' })

/* ══ 有效输入 ═══════════════════════════════════════ */

test('空对象与空数组', () => {
  eq(min('{}'), '{}')
  eq(min('[]'), '[]')
  eq(fmt('{}'), '{}')
  eq(fmt('[]'), '[]')
  eq(fmt('{"a":{},"b":[]}'), '{\n  "a": {},\n  "b": []\n}')
})

test('顶层标量', () => {
  eq(min('42'), '42')
  eq(min('"hi"'), '"hi"')
  eq(min('true'), 'true')
  eq(min('false'), 'false')
  eq(min('null'), 'null')
  eq(min('-0.5e-3'), '-0.5e-3')
})

test('两空格格式化', () => {
  eq(fmt('{"a":1,"b":[1,2]}'), '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}')
})

test('缩进可配置', () => {
  eq(serialize(parse('{"a":1}').value, { indent: '    ' }), '{\n    "a": 1\n}')
  eq(serialize(parse('{"a":1}').value, { indent: '\t' }), '{\n\t"a": 1\n}')
})

test('压缩去掉所有空白', () => {
  eq(
    min('{ "a" : [ 1 , 2 ] , "b" : { "c" : null } }'),
    '{"a":[1,2],"b":{"c":null}}',
  )
})

test('嵌套与空白容忍', () => {
  const src = '\n\t{ "a" :\r\n [ { "b" : [ [ ] , { } ] } ] }  \n'
  eq(min(src), '{"a":[{"b":[[],{}]}]}')
})

test('往返幂等：格式化两次结果相同', () => {
  const src = '{"z":1,"a":[{"k":"v"},null,true,-1.5e10],"s":"a\\"b"}'
  const once = fmt(src)
  eq(fmt(once), once)
})

/* ══ 数字 ═══════════════════════════════════════════ */

test('保留数字原始字面量，不丢精度', () => {
  // 双精度会把它变成 9007199254740992
  eq(min('9007199254740993'), '9007199254740993')
  eq(min('1E400'), '1E400')
  eq(min('0.1000'), '0.1000')
  eq(min('1e+2'), '1e+2')
  eq(min('-0'), '-0')
})

test('合法的数字形式', () => {
  for (const n of [
    '0',
    '-0',
    '1',
    '-1',
    '0.5',
    '-0.5',
    '1e5',
    '1E5',
    '1e+5',
    '1e-5',
    '0.5e10',
    '123.456e-7',
  ]) {
    eq(min(n), n, `应接受 ${n}`)
  }
})

test('拒绝非法数字', () => {
  eq(throws('01').message.includes('前导 0'), true)
  eq(throws('1.').message.includes('小数点'), true)
  eq(throws('.5').message.includes('整数部分'), true)
  eq(throws('+1').message.includes('+'), true)
  eq(throws('1e').message.includes('指数'), true)
  eq(throws('1e+').message.includes('指数'), true)
  throws('- 1')
  throws('0x10')
  throws('Infinity')
  throws('NaN')
})

test('超范围数字给出警告但不报错', () => {
  const { warnings } = parse('1e999')
  ok(
    warnings.some((w) => w.message.includes('双精度')),
    '应有超范围警告',
  )
})

/* ══ 字符串 ═════════════════════════════════════════ */

test('转义序列往返', () => {
  eq(min('"\\"\\\\\\/\\b\\f\\n\\r\\t"'), '"\\"\\\\/\\b\\f\\n\\r\\t"')
  eq(parse('"\\u0041\\u00e9"').value.v, 'Aé')
  eq(min('"\\u0041"'), '"A"')
})

test('控制字符重新转义', () => {
  eq(min('"\\u0000\\u001f"'), '"\\u0000\\u001f"')
})

test('非 ASCII 字符原样输出', () => {
  eq(min('"中文 emoji 🎉"'), '"中文 emoji 🎉"')
})

test('拒绝非法字符串', () => {
  eq(throws('"abc').message.includes('未闭合'), true)
  eq(throws('"a\nb"').message.includes('换行'), true)
  eq(throws('"\\x41"').message.includes('转义'), true)
  eq(throws('"\\u12"').message.includes('十六进制'), true)
  eq(throws("'abc'").message.includes('双引号'), true)
  throws('"a\tb"') // 未转义的 tab 属于控制字符
})

test('空键与含特殊字符的键', () => {
  eq(min('{"":1}'), '{"":1}')
  eq(min('{"a.b[0]":1}'), '{"a.b[0]":1}')
})

/* ══ 结构错误 ═══════════════════════════════════════ */

test('拒绝尾随逗号', () => {
  eq(throws('{"a":1,}').message.includes('尾随逗号'), true)
  eq(throws('[1,2,]').message.includes('尾随逗号'), true)
})

test('拒绝未闭合的括号', () => {
  eq(throws('{"a":1').message.includes('未闭合'), true)
  eq(throws('[1,2').message.includes('未闭合'), true)
  eq(throws('{"a":[1}').message.includes('"]"'), true)
})

test('拒绝缺失的冒号与逗号', () => {
  eq(throws('{"a" 1}').message.includes('":"'), true)
  eq(throws('{"a":1 "b":2}').message.includes('","'), true)
  eq(throws('[1 2]').message.includes('","'), true)
})

test('拒绝空输入与多余内容', () => {
  eq(throws('').message.includes('为空'), true)
  eq(throws('   \n  ').message.includes('为空'), true)
  eq(throws('{} {}').message.includes('多余'), true)
  eq(throws('1 2').message.includes('多余'), true)
})

test('拒绝未加引号的键与非法字面量', () => {
  eq(throws('{a:1}').message.includes('必须是字符串'), true)
  eq(throws('{"a":undefined}').message.includes('无法识别'), true)
  eq(throws('{"a":True}').message.includes('无法识别'), true)
})

test('拒绝注释', () => {
  throws('{"a":1} // 注释')
  throws('{/* x */"a":1}')
})

/* ══ 错误定位 ═══════════════════════════════════════ */

test('错误的行列与偏移都正确', () => {
  //           1         2                3
  const src = '{\n  "a": 1,\n  "b": bad\n}'
  const err = throws(src)
  eq(err.line, 3, '行号')
  eq(err.column, 8, '列号')
  eq(src[err.index], 'b', '偏移应指向 bad 的首字符')
})

test('第一行的错误列号从 1 开始', () => {
  const err = throws('x')
  eq(err.line, 1)
  eq(err.column, 1)
  eq(err.index, 0)
})

test('未闭合的括号指向起始位置', () => {
  const src = '{\n  "a": [\n    1,\n    2\n'
  const err = throws(src)
  eq(err.line, 2, '应指向 [ 所在的行')
  eq(src[err.index], '[')
})

test('CRLF 换行不影响行号', () => {
  const err = throws('{\r\n  "a": oops\r\n}')
  eq(err.line, 2)
})

/* ══ 重复键 ═════════════════════════════════════════ */

test('重复键保留并给出警告', () => {
  const { value, warnings } = parse('{"a":1,"b":2,"a":3}')
  eq(value.entries.length, 3, '三个成员都应保留')
  ok(
    warnings.some((w) => w.message.includes('重复的键')),
    '应有重复键警告',
  )
  eq(min('{"a":1,"a":3}'), '{"a":1,"a":3}')
})

/* ══ 键排序 ═════════════════════════════════════════ */

test('sortKeys 递归排序', () => {
  eq(
    serialize(parse('{"c":1,"a":{"z":1,"b":2},"b":3}').value, {
      indent: '',
      sortKeys: true,
    }),
    '{"a":{"b":2,"z":1},"b":3,"c":1}',
  )
})

test('sortKeys 不打乱数组顺序', () => {
  eq(
    serialize(parse('[3,1,2]').value, { indent: '', sortKeys: true }),
    '[3,1,2]',
  )
})

test('sortKeys 使用自然序（数字感知）', () => {
  eq(
    serialize(parse('{"item10":1,"item9":2,"item1":3}').value, {
      indent: '',
      sortKeys: true,
    }),
    '{"item1":3,"item9":2,"item10":1}',
  )
})

/* ══ 容错修复 ═══════════════════════════════════════ */

const repair = (text) =>
  serialize(parse(text, { lenient: true }).value, { indent: '' })

test('修复：单引号', () => {
  eq(repair("{'a': 'b'}"), '{"a":"b"}')
})

test('修复：未加引号的键', () => {
  eq(repair('{a: 1, b_2: 2, $c: 3}'), '{"a":1,"b_2":2,"$c":3}')
})

test('修复：尾随逗号', () => {
  eq(repair('{"a":1,}'), '{"a":1}')
  eq(repair('[1,2,]'), '[1,2]')
  eq(repair('{"a":[1,2,],}'), '{"a":[1,2]}')
})

test('修复：注释', () => {
  eq(repair('{ // 行注释\n "a": 1 /* 块注释 */ }'), '{"a":1}')
})

test('修复：Python / JS 字面量', () => {
  eq(
    repair('{"a": None, "b": True, "c": False, "d": undefined, "e": NaN}'),
    '{"a":null,"b":true,"c":false,"d":null,"e":null}',
  )
})

test('修复：数字形式', () => {
  eq(
    repair('{"a": +1, "b": .5, "c": 01, "d": 2.}'),
    '{"a":1,"b":0.5,"c":1,"d":2}',
  )
})

test('修复：缺失的逗号', () => {
  eq(repair('{"a":1 "b":2}'), '{"a":1,"b":2}')
})

test('修复：字符串里的裸换行', () => {
  eq(repair('{"a":"x\ny"}'), '{"a":"x\\ny"}')
})

test('修复会报告做了什么', () => {
  const { warnings } = parse("{'a':1,}", { lenient: true })
  ok(warnings.length >= 2, `应至少两条警告，实际 ${warnings.length}`)
  ok(
    warnings.every((w) => w.line >= 1 && w.column >= 1),
    '每条警告都应带位置',
  )
})

test('修复也有底线：结构性错误仍然报错', () => {
  throws('{"a":1', { lenient: true })
  throws('{"a"', { lenient: true })
  throws('', { lenient: true })
})

test('合法 JSON 在 lenient 下无警告且结果不变', () => {
  const src = '{"a":[1,"x",null,true]}'
  const { warnings } = parse(src, { lenient: true })
  eq(warnings.length, 0)
  eq(repair(src), src)
})

/* ══ 与 JSON.parse 对照 ═════════════════════════════ */

test('对随机结构与 JSON.stringify 结果一致', () => {
  const samples = [
    {},
    [],
    { a: 1 },
    [1, 2, 3],
    { a: { b: { c: [1, [2, [3]]] } } },
    { s: 'x"y\\z', n: -0.5, t: true, f: false, z: null },
    { '': '空键', ünïcode: '🎉', nested: [{ deep: [[[{ x: 1 }]]] }] },
    [[[[[[[[[[1]]]]]]]]]],
  ]
  for (const sample of samples) {
    const src = JSON.stringify(sample)
    eq(min(src), src, `压缩输出应与 JSON.stringify 一致：${src}`)
    // 再确认解析结果语义相同
    eq(JSON.stringify(JSON.parse(fmt(src))), src, `格式化后语义应不变：${src}`)
  }
})

test('凡 JSON.parse 拒绝的，我们也拒绝', () => {
  const bad = [
    '{',
    '}',
    '[',
    ']',
    '{,}',
    '[,]',
    '{"a"}',
    '{"a":}',
    '{:1}',
    '[1,,2]',
    'tru',
    'nul',
    '"\\"',
    "{'a':1}",
    '{a:1}',
    '[1,2,]',
    '01',
    '.5',
    '1.',
    '+1',
    '--1',
    'Infinity',
    "'x'",
  ]
  for (const src of bad) {
    let jsonParseFailed = false
    try {
      JSON.parse(src)
    } catch (_) {
      jsonParseFailed = true
    }
    ok(jsonParseFailed, `前提有误：JSON.parse 竟接受了 ${src}`)
    throws(src)
  }
})

/* ══ 高亮可按行切分 ═══════════════════════════════ */

/*
 * 文本视图的虚拟滚动依赖一个前提：把高亮输出按 \n 切开后，每一行的
 * <span> 都是自闭合的 —— 换行符只出现在 span 之外。
 * 这样才能只把可见的几十行塞进 DOM 而不破坏标记。
 * 以下用例锁住这个前提，将来改高亮逻辑时不会悄悄破坏它。
 */

const spanBalanced = (line) =>
  (line.match(/<span/g) || []).length === (line.match(/<\/span>/g) || []).length

test('高亮输出按行切开后，每行的 span 都闭合', () => {
  const samples = [
    '{"a":1,"b":[1,2],"c":{"d":null}}',
    '[[1,2],[3,[4,[5]]]]',
    '{"s":"含 \\n 转义与 \\t 制表","n":9007199254740993}',
    '{"empty":{},"arr":[],"deep":{"x":{"y":{"z":1}}}}',
  ]
  for (const json of samples) {
    const html = serialize(parse(json).value, { indent: '  ', html: true })
    const bad = html.split('\n').filter((l) => !spanBalanced(l))
    eq(bad.length, 0, `这些行的 span 不闭合：${JSON.stringify(bad)}`)
  }
})

test('按行切分再拼回，与整份输出完全一致', () => {
  const json = '{"a":1,"b":["x","y"],"c":{"d":{"e":2}}}'
  for (const opts of [
    { indent: '  ' },
    { indent: '    ' },
    { indent: '  ', html: true },
    { indent: '', html: true },
  ]) {
    const whole = serialize(parse(json).value, opts)
    eq(whole.split('\n').join('\n'), whole, `${JSON.stringify(opts)} 下不一致`)
  }
})

test('压缩模式只有一行', () => {
  const html = serialize(parse('{"a":[1,2,3]}').value, {
    indent: '',
    html: true,
  })
  eq(html.split('\n').length, 1, '压缩输出不该有换行')
})

/* ══ 统计 ═══════════════════════════════════════════ */

test('统计各类型数量', () => {
  const s = stats(parse('{"a":[1,2,{"b":"x","c":true,"d":null}],"e":{}}').value)
  eq(s.objects, 3, 'objects')
  eq(s.arrays, 1, 'arrays')
  eq(s.numbers, 2, 'numbers')
  eq(s.strings, 1, 'strings')
  eq(s.booleans, 1, 'booleans')
  eq(s.nulls, 1, 'nulls')
  eq(s.keys, 5, 'keys')
  eq(s.depth, 4, 'depth')
})

test('深层嵌套：上限内可解析，统计不爆栈', () => {
  const depth = 1000 // 正好是 MAX_DEPTH
  const src = '['.repeat(depth) + ']'.repeat(depth)
  const s = stats(parse(src).value) // stats 用显式栈，不受递归限制
  eq(s.arrays, depth)
  eq(s.depth, depth)
})

test('超过深度上限时报错而非爆栈', () => {
  const src = '['.repeat(1001) + ']'.repeat(1001)
  const err = throws(src) // 必须是 JsonError，不能是 RangeError
  ok(
    err.message.includes('嵌套层数'),
    `错误信息应提到嵌套层数，实际：${err.message}`,
  )
})

test('极深输入也不会抛 RangeError', () => {
  for (const depth of [5000, 20000]) {
    const src = '['.repeat(depth) + ']'.repeat(depth)
    let err
    try {
      parse(src)
    } catch (e) {
      err = e
    }
    ok(
      err instanceof JsonError,
      `深度 ${depth} 应得到 JsonError，实际 ${err && err.name}`,
    )
  }
})

test('上限深度下三种序列化模式都不爆栈', () => {
  const depth = 1000
  const node = parse('['.repeat(depth) + ']'.repeat(depth)).value
  for (const opts of [
    { indent: '' },
    { indent: '  ' },
    { indent: '  ', html: true },
  ]) {
    const out = serialize(node, opts)
    ok(out.length > 0, `${JSON.stringify(opts)} 应产出内容`)
  }
})

/* ══ HTML 高亮 ══════════════════════════════════════ */

test('高亮输出转义 HTML 特殊字符', () => {
  const html = serialize(parse('{"<script>":"a & b > c"}').value, {
    indent: '',
    html: true,
  })
  ok(!html.includes('<script>'), '不应出现未转义的 <script>')
  ok(html.includes('&lt;script&gt;'), '应转义为实体')
  ok(html.includes('&amp;'), '& 应转义')
})

test('高亮输出去掉标签后与纯文本一致', () => {
  const src = '{"a":[1,"x",true,null],"b":{"c":2}}'
  const html = serialize(parse(src).value, { indent: '  ', html: true })
  const stripped = html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
  eq(stripped, fmt(src))
})

test('各类型都带上对应的 token 类', () => {
  const html = serialize(parse('{"k":"s"}').value, { indent: '', html: true })
  ok(html.includes('tok-key'), 'tok-key')
  ok(html.includes('tok-string'), 'tok-string')
  ok(html.includes('tok-punct'), 'tok-punct')
})
