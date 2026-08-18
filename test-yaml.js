/**
 * yaml.js 的测试：解析、序列化、JSON↔YAML 互转。
 * 无依赖，直接 `node test-yaml.js`。
 */
'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

/* ── 把浏览器模块装进沙箱 ─────────────────────────────── */

const sandbox = { window: {}, Intl, TextEncoder, console };
sandbox.global = sandbox;
vm.createContext(sandbox);

for (const file of ['parser.js', 'formatter.js', 'yaml.js']) {
  const code = fs.readFileSync(path.join(__dirname, file), 'utf8');
  vm.runInContext(code, sandbox, { filename: file });
}

const { JsonParser, JsonFormatter, YamlFormat } = sandbox.window;

/* ── 迷你断言框架 ─────────────────────────────────────── */

let pass = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    pass++;
  } catch (err) {
    failures.push({ name, err });
  }
}

function eq(actual, expected, hint) {
  if (typeof actual === 'object' || typeof expected === 'object') {
    assert.deepStrictEqual(actual, expected, hint);
  } else if (actual !== expected) {
    throw new Error(
      `${hint ? hint + '\n' : ''}期望: ${JSON.stringify(expected)}\n实际: ${JSON.stringify(actual)}`
    );
  }
}

function ok(cond, hint) {
  if (!cond) throw new Error(hint || '期望为真');
}

function throws(fn, matcher, hint) {
  let thrown = null;
  try {
    fn();
  } catch (err) {
    thrown = err;
  }
  if (!thrown) throw new Error(hint || '期望抛错，但没有');
  if (matcher && !matcher.test(thrown.message)) {
    throw new Error(`${hint ? hint + '\n' : ''}错误信息不匹配 ${matcher}\n实际: ${thrown.message}`);
  }
  return thrown;
}

/* ── 辅助 ─────────────────────────────────────────────── */

/** YAML → 普通 JS 值，方便用 deepStrictEqual 断言。 */
function load(text) {
  return toPlain(YamlFormat.parse(text).value);
}

function warnings(text) {
  return YamlFormat.parse(text).warnings.map((w) => w.message);
}

/**
 * 节点树 → 原生 JS 值。
 * 注意 node.items 是沙箱里的数组，它的 Array 原型与宿主不同，
 * deepStrictEqual 会因此判不相等；所以这里显式在宿主 realm 重建数组。
 */
function toPlain(node) {
  switch (node.t) {
    case 'object': {
      const out = {};
      for (const e of node.entries) out[e.key] = toPlain(e.value);
      return out;
    }
    case 'array':  return Array.from(node.items, toPlain);
    case 'string': return node.v;
    case 'number': return Number(node.raw);
    case 'bool':   return node.v;
    default:       return null;
  }
}

/** JSON 文本 → YAML 文本。 */
const jsonToYaml = (json, opts) =>
  YamlFormat.serialize(JsonParser.parse(json).value, opts);

/** YAML 文本 → JSON 文本。 */
const yamlToJson = (yaml, indent) =>
  JsonFormatter.serialize(YamlFormat.parse(yaml).value, { indent: indent === undefined ? '  ' : indent });

/** YAML → YAML，用来验证「解析 + 序列化」是不动点。 */
const roundtrip = (yaml, opts) => YamlFormat.serialize(YamlFormat.parse(yaml).value, opts);

/* ══ 1. 基础块结构 ════════════════════════════════════ */

test('简单映射', () => {
  eq(load('name: mako\nage: 3'), { name: 'mako', age: 3 });
});

test('简单序列', () => {
  eq(load('- a\n- b\n- c'), ['a', 'b', 'c']);
});

test('嵌套映射', () => {
  eq(load('a:\n  b:\n    c: 1'), { a: { b: { c: 1 } } });
});

test('映射里的序列', () => {
  eq(load('list:\n  - 1\n  - 2'), { list: [1, 2] });
});

test('序列与父键同缩进（YAML 允许）', () => {
  eq(load('list:\n- 1\n- 2'), { list: [1, 2] });
});

test('序列里的映射（紧凑写法）', () => {
  eq(load('- name: a\n  id: 1\n- name: b\n  id: 2'),
     [{ name: 'a', id: 1 }, { name: 'b', id: 2 }]);
});

test('序列嵌序列', () => {
  eq(load('- - 1\n  - 2\n- - 3'), [[1, 2], [3]]);
});

test('短横线独占一行，值在下一行', () => {
  eq(load('-\n  a: 1\n-\n  a: 2'), [{ a: 1 }, { a: 2 }]);
});

test('深层混合结构', () => {
  const yaml = [
    'server:',
    '  host: localhost',
    '  ports:',
    '    - 80',
    '    - 443',
    '  tls:',
    '    enabled: true',
    '    ciphers: []',
    'users:',
    '  - name: a',
    '    roles: [admin, dev]',
    '  - name: b',
    '    roles: []',
  ].join('\n');

  eq(load(yaml), {
    server: { host: 'localhost', ports: [80, 443], tls: { enabled: true, ciphers: [] } },
    users: [{ name: 'a', roles: ['admin', 'dev'] }, { name: 'b', roles: [] }],
  });
});

test('顶层标量', () => {
  eq(load('42'), 42);
  eq(load('hello'), 'hello');
  eq(load('true'), true);
  eq(load('~'), null);
});

test('空值：键后面什么都没有', () => {
  eq(load('a:\nb: 1'), { a: null, b: 1 });
});

test('空输入报错', () => {
  throws(() => load(''), /输入为空/);
  throws(() => load('\n\n  \n'), /输入为空/);
  throws(() => load('# 只有注释'), /输入为空/);
});

/* ══ 2. 标量类型（YAML 1.2 core schema）══════════════ */

test('null 的各种写法', () => {
  eq(load('a: ~\nb: null\nc: Null\nd: NULL\ne:'),
     { a: null, b: null, c: null, d: null, e: null });
});

test('布尔的各种写法', () => {
  eq(load('a: true\nb: True\nc: TRUE\nd: false\ne: False\nf: FALSE'),
     { a: true, b: true, c: true, d: false, e: false, f: false });
});

test('yes/no/on/off 按 1.2 是字符串', () => {
  eq(load('a: yes\nb: no\nc: on\nd: off\ne: y\nf: n'),
     { a: 'yes', b: 'no', c: 'on', d: 'off', e: 'y', f: 'n' });
});

test('yes/no 给出 1.1 分歧的警告', () => {
  const w = warnings('country: NO');
  eq(w.length, 1);
  ok(/1\.1 会当成布尔值/.test(w[0]), w[0]);
});

test('1.1 布尔警告只提示一次', () => {
  eq(warnings('a: yes\nb: no\nc: on').length, 1);
});

test('整数', () => {
  eq(load('a: 0\nb: 42\nc: -17\nd: +5'), { a: 0, b: 42, c: -17, d: 5 });
});

test('浮点数', () => {
  eq(load('a: 1.5\nb: -0.25\nc: .5\nd: 5.\ne: 1e3\nf: 1.2E-3'),
     { a: 1.5, b: -0.25, c: 0.5, d: 5, e: 1000, f: 0.0012 });
});

test('十六进制与八进制', () => {
  eq(load('a: 0x1f\nb: 0xFF\nc: 0o17\nd: -0x10'), { a: 31, b: 255, c: 15, d: -16 });
});

test('数字字面量转成合法 JSON', () => {
  eq(yamlToJson('a: 0x1f\nb: .5\nc: 5.\nd: +7\ne: 1E3'),
     '{\n  "a": 31,\n  "b": 0.5,\n  "c": 5,\n  "d": 7,\n  "e": 1e3\n}');
});

test('大整数不丢精度', () => {
  const json = yamlToJson('big: 9007199254740993');
  ok(json.includes('9007199254740993'), json);
});

test('大十六进制整数用 BigInt 转换', () => {
  eq(yamlToJson('big: 0x20000000000001'), '{\n  "big": 9007199254740993\n}');
});

test('前导 0 给警告', () => {
  const w = warnings('a: 0123');
  eq(w.length, 1);
  ok(/前导 0/.test(w[0]), w[0]);
  eq(load('a: 0123'), { a: 123 });
});

test('.inf / .nan 转 null 并警告', () => {
  eq(load('a: .inf\nb: -.inf\nc: .nan'), { a: null, b: null, c: null });
  eq(warnings('a: .inf').length, 1);
  ok(/无法用 JSON 表示/.test(warnings('a: .nan')[0]));
});

test('像数字但不是数字的仍是字符串', () => {
  eq(load('a: 1.2.3\nb: 1-2\nc: 0x\nd: 12abc'),
     { a: '1.2.3', b: '1-2', c: '0x', d: '12abc' });
});

test('版本号不会被误判成数字', () => {
  eq(load('version: 1.2.3'), { version: '1.2.3' });
});

/* ══ 3. 引号 ══════════════════════════════════════════ */

test('单引号', () => {
  eq(load("a: 'hello'"), { a: 'hello' });
});

test("单引号里 '' 是转义", () => {
  eq(load("a: 'it''s'"), { a: "it's" });
});

test('单引号里的反斜杠不转义', () => {
  eq(load("a: 'C:\\path\\n'"), { a: 'C:\\path\\n' });
});

test('双引号与转义', () => {
  eq(load('a: "line1\\nline2\\ttab"'), { a: 'line1\nline2\ttab' });
});

test('双引号里的 unicode 转义', () => {
  eq(load('a: "\\u00e9\\x41"'), { a: '\u00e9A' });
});

test('\\U 八位转义（emoji）', () => {
  eq(load('a: "\\U0001F600"'), { a: '\u{1F600}' });
});

test('转义位数不足报错', () => {
  throws(() => load('a: "\\u12"'), /需要 4 位十六进制/);
  throws(() => load('a: "\\x1"'), /需要 2 位十六进制/);
});

test('YAML 特有的转义', () => {
  eq(load('a: "\\0\\a\\e\\_\\N"'), { a: '\u0000\u0007\u001b\u00a0\u0085' });
});

test('无法识别的转义给警告', () => {
  const w = warnings('a: "\\q"');
  eq(w.length, 1);
  ok(/无法识别的转义/.test(w[0]), w[0]);
  eq(load('a: "\\q"'), { a: 'q' });
});

test('引号保护了本会被解析成别的类型的值', () => {
  eq(load('a: "true"\nb: "42"\nc: "null"\nd: "~"'),
     { a: 'true', b: '42', c: 'null', d: '~' });
});

test('引号内的 # 与 : 不被特殊处理', () => {
  eq(load('a: "x # y"\nb: "k: v"'), { a: 'x # y', b: 'k: v' });
});

test('引号键', () => {
  eq(load('"a b": 1\n\'c:d\': 2'), { 'a b': 1, 'c:d': 2 });
});

test('引号未闭合报错', () => {
  throws(() => load('a: "unterminated'), /引号标量未闭合/);
});

test('引号标量之后有多余内容报错', () => {
  throws(() => load('a: "x" junk'), /引号标量之后有多余内容/);
});

test('引号标量后跟注释是允许的', () => {
  eq(load('a: "x"  # 说明'), { a: 'x' });
});

/* ══ 4. 注释 ══════════════════════════════════════════ */

test('整行注释', () => {
  eq(load('# 头部\na: 1\n# 中间\nb: 2'), { a: 1, b: 2 });
});

test('行尾注释', () => {
  eq(load('a: 1  # 说明\nb: two # 另一个'), { a: 1, b: 'two' });
});

test('# 前面没空格时不算注释', () => {
  eq(load('a: x#y'), { a: 'x#y' });
});

test('注释不影响缩进判断', () => {
  eq(load('a:\n  # 注释\n  b: 1'), { a: { b: 1 } });
});

test('键后面只有注释时，值在后续行', () => {
  eq(load('a: # 说明\n  b: 1'), { a: { b: 1 } });
});

test('短横线后面只有注释时，值在后续行', () => {
  // 等同于单独的 "-"：注释不是值
  eq(load('- # 说明\n  a: 1'), [{ a: 1 }]);
  eq(load('- # 说明\n- 2'), [null, 2]);
  eq(load('- - [1]\n  - # 说明\n    a: 1'), [[[1], { a: 1 }]]);
});

/* ══ 5. 块标量 ════════════════════════════════════════ */

test('| 保留换行', () => {
  eq(load('a: |\n  line1\n  line2\n'), { a: 'line1\nline2\n' });
});

test('clip：原文末尾没换行时不凭空补一个', () => {
  // 与 PyYAML 对齐：最后一行没有换行，clip 就没有换行可留
  eq(load('a: |\n  x'), { a: 'x' });
  eq(load('a: |\n  x\n'), { a: 'x\n' });
  // 后面还有别的键时，那一行当然是有换行的
  eq(load('a: |\n  x\nb: 1'), { a: 'x\n', b: 1 });
});

test('|- 去掉结尾换行', () => {
  eq(load('a: |-\n  line1\n  line2'), { a: 'line1\nline2' });
});

test('|+ 保留全部结尾换行', () => {
  eq(load('a: |+\n  x\n\n\nb: 1'), { a: 'x\n\n\n', b: 1 });
});

test('| 保留内部空行', () => {
  eq(load('a: |\n  x\n\n  y\n'), { a: 'x\n\ny\n' });
});

test('| 保留相对缩进', () => {
  eq(load('a: |\n  x\n    indented\n  y\n'), { a: 'x\n  indented\ny\n' });
});

test('> 折叠换行为空格', () => {
  eq(load('a: >\n  line1\n  line2\n'), { a: 'line1 line2\n' });
});

test('> 空行变换行', () => {
  eq(load('a: >\n  p1a\n  p1b\n\n  p2\n'), { a: 'p1a p1b\np2\n' });
});

test('> 更深缩进的行保留换行', () => {
  eq(load('a: >\n  normal\n    deeper\n  normal2\n'), { a: 'normal\n  deeper\nnormal2\n' });
});

test('>- 折叠并去掉结尾换行', () => {
  eq(load('a: >-\n  x\n  y'), { a: 'x y' });
});

test('块标量的显式缩进指示', () => {
  eq(load('a: |2\n   x\n   y\n'), { a: ' x\n y\n' });
});

test('块标量后面还能接别的键', () => {
  eq(load('a: |\n  text\nb: 1'), { a: 'text\n', b: 1 });
});

test('块标量在序列里', () => {
  eq(load('- |\n  x\n- |\n  y\n'), ['x\n', 'y\n']);
});

test('空块标量', () => {
  eq(load('a: |\nb: 1'), { a: '', b: 1 });
});

test('块标量头部无法识别时报错', () => {
  throws(() => load('a: |x\n  y'), /块标量的头部无法识别/);
});

/* ══ 6. 流式集合 ══════════════════════════════════════ */

test('流式序列', () => {
  eq(load('a: [1, 2, 3]'), { a: [1, 2, 3] });
});

test('流式映射', () => {
  eq(load('a: {x: 1, y: 2}'), { a: { x: 1, y: 2 } });
});

test('流式嵌套', () => {
  eq(load('a: [{x: 1}, [2, 3], null]'), { a: [{ x: 1 }, [2, 3], null] });
});

test('顶层流式集合', () => {
  eq(load('[1, 2]'), [1, 2]);
  eq(load('{a: 1}'), { a: 1 });
});

test('空流式集合', () => {
  eq(load('a: []\nb: {}'), { a: [], b: {} });
});

test('流式集合可跨行', () => {
  eq(load('a: [\n  1,\n  2,\n]'), { a: [1, 2] });
  eq(load('a: {\n  x: 1,\n  y: 2\n}'), { a: { x: 1, y: 2 } });
});

test('流式集合容忍尾随逗号', () => {
  eq(load('a: [1, 2,]\nb: {x: 1,}'), { a: [1, 2], b: { x: 1 } });
});

test('流式集合里的引号', () => {
  eq(load('a: ["x, y", \'z\']'), { a: ['x, y', 'z'] });
});

test('流式集合里的注释', () => {
  eq(load('a: [\n  1,  # 一\n  2,  # 二\n]'), { a: [1, 2] });
});

test('流式集合未闭合报错', () => {
  throws(() => load('a: [1, 2'), /流式集合未闭合/);
  throws(() => load('a: {x: 1'), /流式集合未闭合/);
});

test('流式映射里可以只写键不写值', () => {
  // {b} 里的 b 是一个值为 null 的键；{x 1} 整体是键 "x 1"
  eq(load('a: {x 1}'), { a: { 'x 1': null } });
  eq(load('a: {k: 1, b}'), { a: { k: 1, b: null } });
});

test('块标量开头的空行是内容', () => {
  eq(load('a: >\n\n  text\n'), { a: '\ntext\n' });
  eq(load('a: |\n\n  text\n'), { a: '\ntext\n' });
});

test('流式集合里的裸标量允许含空格', () => {
  // YAML 里 [1 2] 是一个标量 "1 2"，不是缺了逗号的两项
  eq(load('a: [1 2]'), { a: ['1 2'] });
});

test('流式集合缺分隔符时报错', () => {
  throws(() => load('a: [{x: 1} {y: 2}]'), /期望 "," 或 "\]"/);
});

test('流式集合之后有多余内容报错', () => {
  throws(() => load('a: [1] junk'), /流式集合之后有多余内容/);
});

test('流式集合后跟注释是允许的', () => {
  eq(load('a: [1]  # 说明'), { a: [1] });
});

test('不支持流式集合当键', () => {
  throws(() => load('[a]: 1'), /不支持用流式集合作为键/);
});

/* ══ 7. 锚点、别名、合并键 ════════════════════════════ */

test('锚点与别名（标量）', () => {
  eq(load('a: &v 1\nb: *v'), { a: 1, b: 1 });
});

test('锚点与别名（映射）', () => {
  eq(load('base: &b\n  x: 1\n  y: 2\ncopy: *b'),
     { base: { x: 1, y: 2 }, copy: { x: 1, y: 2 } });
});

test('锚点与别名（序列）', () => {
  eq(load('a: &s [1, 2]\nb: *s'), { a: [1, 2], b: [1, 2] });
});

test('别名在流式集合里', () => {
  eq(load('a: &v 1\nb: [*v, *v]'), { a: 1, b: [1, 1] });
});

test('别名找不到锚点时报错', () => {
  throws(() => load('a: *missing'), /找不到对应的锚点/);
});

test('合并键 <<', () => {
  const yaml = 'base: &b\n  x: 1\n  y: 2\nchild:\n  <<: *b\n  y: 99';
  eq(load(yaml), { base: { x: 1, y: 2 }, child: { x: 1, y: 99 } });
});

test('合并键：显式键优先，与写的顺序无关', () => {
  const yaml = 'base: &b\n  x: 1\nchild:\n  x: 99\n  <<: *b';
  eq(load(yaml).child, { x: 99 });
});

test('合并多个锚点，前面的优先', () => {
  const yaml = [
    'a: &a',
    '  x: 1',
    'b: &b',
    '  x: 2',
    '  y: 3',
    'c:',
    '  <<: [*a, *b]',
  ].join('\n');
  eq(load(yaml).c, { x: 1, y: 3 });
});

test('合并键的值不是映射时给警告', () => {
  const w = warnings('a: &v 1\nb:\n  <<: *v');
  ok(w.some((m) => /合并键 << 的值不是映射/.test(m)), JSON.stringify(w));
});

test('不支持别名当键', () => {
  throws(() => load('*a: 1'), /不支持用别名作为键/);
});

/* ══ 8. 标签 ══════════════════════════════════════════ */

test('!!str 把数字变字符串', () => {
  eq(load('a: !!str 42'), { a: '42' });
});

test('!!int 把字符串变数字', () => {
  eq(load('a: !!int "42"'), { a: 42 });
});

test('!!float', () => {
  eq(load('a: !!float "1.5"'), { a: 1.5 });
});

test('!!bool', () => {
  eq(load('a: !!bool "yes"\nb: !!bool "no"'), { a: true, b: false });
});

test('!!null', () => {
  eq(load('a: !!null x'), { a: null });
});

test('!!map / !!seq 不改变结构', () => {
  eq(load('a: !!map\n  x: 1'), { a: { x: 1 } });
  eq(load('a: !!seq\n  - 1'), { a: [1] });
});

test('无法识别的标签给警告并忽略', () => {
  const w = warnings('a: !custom 1');
  eq(w.length, 1);
  ok(/已忽略无法识别的标签/.test(w[0]), w[0]);
  eq(load('a: !custom 1'), { a: 1 });
});

test('!!int 用在非数字上报错', () => {
  throws(() => load('a: !!int "abc"'), /不是有效数字/);
});

test('!!map 用在序列上报错', () => {
  throws(() => load('a: !!map\n  - 1'), /不是映射/);
});

test('锚点与标签同时出现', () => {
  eq(load('a: !!str &v 42\nb: *v'), { a: '42', b: '42' });
});

/* ══ 9. 多文档 ════════════════════════════════════════ */

test('单文档带 --- 前缀', () => {
  eq(load('---\na: 1'), { a: 1 });
});

test('--- 后紧跟内容', () => {
  eq(load('--- 42'), 42);
});

test('多文档合并为数组并警告', () => {
  eq(load('---\na: 1\n---\na: 2'), [{ a: 1 }, { a: 2 }]);
  ok(/2 个 YAML 文档/.test(warnings('---\na: 1\n---\na: 2')[0]));
});

test('文档结束标记 ...', () => {
  eq(load('a: 1\n...'), { a: 1 });
});

test('空文档', () => {
  eq(load('---\n---\na: 1'), [null, { a: 1 }]);
});

test('%YAML 指令给警告后忽略', () => {
  eq(load('%YAML 1.2\n---\na: 1'), { a: 1 });
  ok(/已忽略指令 %YAML/.test(warnings('%YAML 1.2\n---\na: 1')[0]));
});

/* ══ 10. 错误位置 ═════════════════════════════════════ */

test('错误带行列信息', () => {
  const err = throws(() => load('a: 1\nb: [1, 2'));
  eq(err.line, 2);
  eq(typeof err.column, 'number');
  eq(typeof err.index, 'number');
});

test('错误位置的 index 与行列自洽', () => {
  const text = 'a: 1\nb: "unterminated';
  const err = throws(() => load(text));
  eq(err.line, 2);
  // index 应落在第 2 行内
  ok(err.index >= 5 && err.index <= text.length, `index=${err.index}`);
  eq(text[err.index], '"');
});

test('CRLF 换行不影响列号', () => {
  const err = throws(() => load('a: 1\r\nb: "x'));
  eq(err.line, 2);
  eq(err.column, 4);
});

test('缩进错误报出期望对齐的列', () => {
  const err = throws(() => load('a: 1\n  b: 2'), /映射的键应对齐到第 1 列/);
  eq(err.line, 2);
});

test('Tab 缩进报错', () => {
  const err = throws(() => load('a:\n\tb: 1'), /不允许用 Tab 缩进/);
  eq(err.line, 2);
});

test('警告带位置信息', () => {
  const w = YamlFormat.parse('a: 0123').warnings[0];
  eq(w.line, 1);
  eq(w.column, 4);
  eq(typeof w.index, 'number');
});

test('缺冒号报错', () => {
  throws(() => load('a: 1\njust text here\n'), /意外的内容|缺少 ":"/);
});

test('不支持显式复杂键', () => {
  throws(() => load('? a\n: 1'), /不支持显式复杂键/);
});

test('空引号键是合法的（JSON 里也允许）', () => {
  eq(load('a: 1\n"": 2'), { a: 1, '': 2 });
});

test('真正的空键报错', () => {
  throws(() => load(': 2'), /映射的键不能为空/);
});

/* ══ 11. 重复键 ═══════════════════════════════════════ */

test('重复键全部保留并警告', () => {
  const result = YamlFormat.parse('a: 1\na: 2');
  eq(result.value.entries.length, 2);
  eq(result.warnings.length, 1);
  ok(/重复的键 "a"/.test(result.warnings[0].message));
});

test('重复键的警告指出首次出现的行', () => {
  const w = YamlFormat.parse('a: 1\nb: 2\na: 3').warnings[0];
  ok(/首次出现在第 1 行/.test(w.message), w.message);
  eq(w.line, 3);
});

test('流式映射里的重复键也警告', () => {
  eq(YamlFormat.parse('x: {a: 1, a: 2}').warnings.length, 1);
});

/* ══ 12. 序列化：节点树 → YAML ════════════════════════ */

test('序列化简单映射', () => {
  eq(jsonToYaml('{"a":1,"b":"x"}'), 'a: 1\nb: x');
});

test('序列化嵌套映射', () => {
  eq(jsonToYaml('{"a":{"b":{"c":1}}}'), 'a:\n  b:\n    c: 1');
});

test('序列化数组', () => {
  eq(jsonToYaml('[1,2,3]'), '- 1\n- 2\n- 3');
});

test('序列化对象数组用紧凑写法', () => {
  eq(jsonToYaml('[{"a":1,"b":2},{"a":3}]'), '- a: 1\n  b: 2\n- a: 3');
});

test('序列化嵌套数组', () => {
  eq(jsonToYaml('[[1,2],[3]]'), '- - 1\n  - 2\n- - 3');
});

test('序列化映射里的数组', () => {
  eq(jsonToYaml('{"list":[1,2]}'), 'list:\n  - 1\n  - 2');
});

test('序列化空集合写成 {} / []', () => {
  eq(jsonToYaml('{"a":{},"b":[]}'), 'a: {}\nb: []');
});

test('序列化 null 与布尔', () => {
  eq(jsonToYaml('{"a":null,"b":true,"c":false}'), 'a: null\nb: true\nc: false');
});

test('序列化保留数字原始字面量', () => {
  eq(jsonToYaml('{"a":9007199254740993,"b":1e400,"c":0.1000}'),
     'a: 9007199254740993\nb: 1e400\nc: 0.1000');
});

test('缩进宽度可配置', () => {
  eq(jsonToYaml('{"a":{"b":1}}', { indent: 4 }), 'a:\n    b: 1');
});

test('缩进 0 会被夹到 1（YAML 靠缩进表结构）', () => {
  eq(jsonToYaml('{"a":{"b":1}}', { indent: 0 }), 'a:\n b: 1');
});

test('sortKeys 递归排序', () => {
  eq(jsonToYaml('{"b":1,"a":{"d":1,"c":2}}', { sortKeys: true }),
     'a:\n  c: 2\n  d: 1\nb: 1');
});

test('sortKeys 不动数组顺序', () => {
  eq(jsonToYaml('{"a":[3,1,2]}', { sortKeys: true }), 'a:\n  - 3\n  - 1\n  - 2');
});

test('flow 模式压成单行', () => {
  eq(jsonToYaml('{"a":[1,2],"b":{"c":1}}', { flow: true }), '{a: [1, 2], b: {c: 1}}');
});

test('flow 模式的空集合', () => {
  eq(jsonToYaml('{"a":{},"b":[]}', { flow: true }), '{a: {}, b: []}');
});

/* ══ 13. 序列化：引号策略 ═════════════════════════════ */

test('普通字符串不加引号', () => {
  eq(jsonToYaml('{"a":"hello world"}'), 'a: hello world');
});

test('会被误读成别的类型的字符串要加引号', () => {
  eq(jsonToYaml('{"a":"true","b":"42","c":"null","d":"~","e":"1.5"}'),
     'a: "true"\nb: "42"\nc: "null"\nd: "~"\ne: "1.5"');
});

test('yes/no 加引号（防 1.1 解析器变布尔）', () => {
  eq(jsonToYaml('{"a":"yes","b":"NO","c":"on"}'), 'a: "yes"\nb: "NO"\nc: "on"');
});

test('空字符串加引号', () => {
  eq(jsonToYaml('{"a":""}'), 'a: ""');
});

test('首尾空白加引号', () => {
  eq(jsonToYaml('{"a":" x","b":"x "}'), 'a: " x"\nb: "x "');
});

test('以指示符开头的字符串加引号', () => {
  eq(jsonToYaml('{"a":"- x","b":"#x","c":"*x","d":"&x","e":"[x"}'),
     'a: "- x"\nb: "#x"\nc: "*x"\nd: "&x"\ne: "[x"');
});

test('含 ": " 或 " #" 的字符串加引号', () => {
  eq(jsonToYaml('{"a":"k: v","b":"x #y","c":"end:"}'),
     'a: "k: v"\nb: "x #y"\nc: "end:"');
});

test('控制字符转义', () => {
  eq(jsonToYaml('{"a":"x\\u0000y\\u001bz"}'), 'a: "x\\0y\\ez"');
});

test('制表符转义', () => {
  eq(jsonToYaml('{"a":"x\\ty"}'), 'a: "x\\ty"');
});

test('键也按同样规则加引号', () => {
  eq(jsonToYaml('{"a b":1,"true":2,"c:d":3,"":4}'),
     'a b: 1\n"true": 2\n"c:d": 3\n"": 4');
});

test('流式上下文里含逗号方括号的字符串要加引号', () => {
  eq(jsonToYaml('{"a":"x,y","b":"p[q]"}', { flow: true }), '{a: "x,y", b: "p[q]"}');
});

test('同一个字符串在块式下不必加引号', () => {
  eq(jsonToYaml('{"a":"x,y"}'), 'a: x,y');
});

/* ══ 14. 序列化：多行字符串用块标量 ══════════════════ */

test('多行字符串写成 |', () => {
  eq(jsonToYaml('{"a":"l1\\nl2\\n"}'), 'a: |\n  l1\n  l2');
});

test('不以换行结尾的多行字符串写成 |-', () => {
  eq(jsonToYaml('{"a":"l1\\nl2"}'), 'a: |-\n  l1\n  l2');
});

test('多个结尾换行写成 |+', () => {
  eq(jsonToYaml('{"a":"x\\n\\n\\n"}'), 'a: |+\n  x\n\n');
});

test('块标量保留内部空行', () => {
  eq(jsonToYaml('{"a":"l1\\n\\nl2\\n"}'), 'a: |\n  l1\n\n  l2');
});

test('块标量在数组里', () => {
  eq(jsonToYaml('["a\\nb\\n"]'), '- |\n  a\n  b');
});

test('行尾有空白时退回双引号（块标量会吃掉它）', () => {
  eq(jsonToYaml('{"a":"x \\ny\\n"}'), 'a: "x \\ny\\n"');
});

test('首行缩进时退回双引号（会被当成缩进指示）', () => {
  eq(jsonToYaml('{"a":"  x\\ny\\n"}'), 'a: "  x\\ny\\n"');
});

test('含 \\r 时退回双引号', () => {
  eq(jsonToYaml('{"a":"x\\r\\ny\\n"}'), 'a: "x\\r\\ny\\n"');
});

test('块标量嵌在深层结构里缩进正确', () => {
  eq(jsonToYaml('{"a":{"b":"x\\ny\\n"}}'), 'a:\n  b: |\n    x\n    y');
});

/* ══ 15. 往返一致性 ═══════════════════════════════════ */

/** JSON → YAML → JSON 应该回到原样。 */
function jsonRoundtrip(json) {
  const once = JsonFormatter.serialize(JsonParser.parse(json).value, { indent: '  ' });
  const viaYaml = YamlFormat.serialize(JsonParser.parse(json).value);
  const back = JsonFormatter.serialize(YamlFormat.parse(viaYaml).value, { indent: '  ' });
  eq(back, once, `经 YAML 往返后不一致\nYAML:\n${viaYaml}`);
}

test('往返：简单对象', () => {
  jsonRoundtrip('{"a":1,"b":"x","c":true,"d":null}');
});

test('往返：嵌套结构', () => {
  jsonRoundtrip('{"a":{"b":[1,2,{"c":3}]},"d":[[1],[2,3]]}');
});

test('往返：空集合', () => {
  jsonRoundtrip('{"a":{},"b":[],"c":[{}],"d":[[]]}');
});

test('往返：需要引号的字符串', () => {
  jsonRoundtrip('{"a":"true","b":"42","c":"","d":" x ","e":"k: v","f":"#h","g":"yes"}');
});

test('往返：多行字符串', () => {
  jsonRoundtrip('{"a":"l1\\nl2\\n","b":"l1\\nl2","c":"x\\n\\n\\n","d":"x \\ny"}');
});

test('往返：控制字符与 unicode', () => {
  jsonRoundtrip('{"a":"\\u0000\\u001b\\t","b":"中文 emoji \\ud83d\\ude00"}');
});

test('往返：大数字与特殊字面量', () => {
  jsonRoundtrip('{"a":9007199254740993,"b":1e400,"c":-0,"d":0.1000}');
});

test('往返：数组里的标量种类齐全', () => {
  jsonRoundtrip('[1,"x",true,false,null,{},[],1.5,-3]');
});

test('往返：flow 模式也能读回来', () => {
  const json = '{"a":[1,2],"b":{"c":"x, y"},"d":[]}';
  const flowYaml = YamlFormat.serialize(JsonParser.parse(json).value, { flow: true });
  eq(JsonFormatter.serialize(YamlFormat.parse(flowYaml).value, { indent: '' }),
     JsonFormatter.serialize(JsonParser.parse(json).value, { indent: '' }));
});

test('往返：YAML → YAML 是不动点', () => {
  const yaml = [
    'server:',
    '  host: localhost',
    '  ports:',
    '    - 80',
    '    - 443',
    'users:',
    '  - name: a',
    '    admin: true',
    '  - name: b',
    '    admin: false',
    'note: |',
    '  line1',
    '  line2',
  ].join('\n');

  const once = roundtrip(yaml);
  eq(roundtrip(once), once, `二次序列化不稳定\n第一次:\n${once}`);
  eq(load(once), load(yaml));
});

test('往返：sortKeys 输出仍可解析', () => {
  const yaml = jsonToYaml('{"b":1,"a":{"d":1,"c":2}}', { sortKeys: true });
  eq(load(yaml), { a: { c: 2, d: 1 }, b: 1 });
});

test('往返：非 2 空格缩进输出仍可解析', () => {
  for (const indent of [1, 3, 4, 8]) {
    const yaml = jsonToYaml('{"a":{"b":[1,{"c":2}]}}', { indent });
    eq(load(yaml), { a: { b: [1, { c: 2 }] } }, `indent=${indent} 的输出解析错了:\n${yaml}`);
  }
});

/* ══ 16. 与 JS 内置 JSON 交叉验证 ═════════════════════ */

test('交叉验证：YAML 解析结果与 JSON.parse 一致', () => {
  const cases = [
    '{"a":1,"b":[1,2,3]}',
    '{"nested":{"deep":{"deeper":[{"x":1}]}}}',
    '[true,false,null,0,-1,1.5]',
    '{"s":"with \\"quotes\\" and \\\\ backslash"}',
    '{"unicode":"中文 \\u00e9"}',
  ];

  for (const json of cases) {
    const yaml = YamlFormat.serialize(JsonParser.parse(json).value);
    eq(load(yaml), JSON.parse(json), `原始: ${json}\nYAML:\n${yaml}`);
  }
});

test('交叉验证：随机结构', () => {
  // 固定序列的伪随机，保证失败可复现
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  const gen = (depth) => {
    const pick = rand();
    if (depth > 3 || pick < 0.35) {
      const kind = Math.floor(rand() * 5);
      if (kind === 0) return Math.floor(rand() * 2000) - 1000;
      if (kind === 1) return ['x', 'true', '', 'a b', 'k: v', '#h', 'yes', '1.5'][Math.floor(rand() * 8)];
      if (kind === 2) return rand() < 0.5;
      if (kind === 3) return null;
      return Number((rand() * 100).toFixed(3));
    }
    if (pick < 0.7) {
      const n = Math.floor(rand() * 4);
      const arr = [];
      for (let i = 0; i < n; i++) arr.push(gen(depth + 1));
      return arr;
    }
    const n = Math.floor(rand() * 4);
    const obj = {};
    for (let i = 0; i < n; i++) obj['k' + i] = gen(depth + 1);
    return obj;
  };

  for (let i = 0; i < 200; i++) {
    const value = gen(0);
    const json = JSON.stringify(value);
    const yaml = YamlFormat.serialize(JsonParser.parse(json).value);
    let parsed;
    try {
      parsed = load(yaml);
    } catch (err) {
      throw new Error(`第 ${i} 个用例解析失败: ${err.message}\nJSON: ${json}\nYAML:\n${yaml}`);
    }
    eq(parsed, JSON.parse(json), `第 ${i} 个用例\nJSON: ${json}\nYAML:\n${yaml}`);
  }
});

/* ══ 17. 高亮 HTML ════════════════════════════════════ */

test('html 模式输出 token span', () => {
  const html = jsonToYaml('{"a":1,"b":"x"}', { html: true });
  ok(html.includes('<span class="tok-key">a</span>'), html);
  ok(html.includes('<span class="tok-number">1</span>'), html);
  ok(html.includes('<span class="tok-string">x</span>'), html);
});

test('html 模式转义 HTML 特殊字符', () => {
  const html = jsonToYaml('{"a":"<script>&"}', { html: true });
  ok(!html.includes('<script>'), html);
  ok(html.includes('&lt;script&gt;&amp;'), html);
});

test('html 模式的键含特殊字符时也转义', () => {
  const html = jsonToYaml('{"<k>":1}', { html: true });
  ok(!html.includes('<k>'), html);
});

test('剥掉 span 后与纯文本一致', () => {
  const json = '{"a":[1,"x",null,true],"b":{"c":"y"},"d":"l1\\nl2\\n"}';
  const plain = jsonToYaml(json);
  const stripped = jsonToYaml(json, { html: true })
    .replace(/<span class="tok-[a-z]+">/g, '')
    .replace(/<\/span>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  eq(stripped, plain);
});

test('flow 模式的 html 输出', () => {
  const html = jsonToYaml('{"a":[1]}', { flow: true, html: true });
  ok(html.includes('tok-punct'), html);
  ok(html.includes('tok-key'), html);
});

/* ══ 18. 统计复用 ═════════════════════════════════════ */

test('YAML 解析出的树能直接喂给 stats', () => {
  const node = YamlFormat.parse('a:\n  - 1\n  - x\nb: true\nc: null').value;
  const stats = JsonFormatter.stats(node);
  eq(stats.objects, 1);
  eq(stats.arrays, 1);
  eq(stats.numbers, 1);
  eq(stats.strings, 1);
  eq(stats.booleans, 1);
  eq(stats.nulls, 1);
  eq(stats.keys, 3);
});

test('YAML 解析出的树能直接喂给 JSON 序列化', () => {
  eq(JsonFormatter.serialize(YamlFormat.parse('a: 1\nb: [x]').value, { indent: '' }),
     '{"a":1,"b":["x"]}');
});

/* ══ 19. 深度限制 ═════════════════════════════════════ */

test('1000 层嵌套能解析', () => {
  // 用流式序列造深层结构，比块式紧凑
  const depth = 1000;
  const yaml = '['.repeat(depth) + ']'.repeat(depth);
  const result = YamlFormat.parse(yaml);
  let node = result.value;
  let n = 0;
  while (node.t === 'array' && node.items.length) { node = node.items[0]; n++; }
  eq(n, depth - 1);
});

test('超过 1000 层给正常错误而不是 RangeError', () => {
  for (const depth of [1001, 5000, 20000]) {
    const yaml = '['.repeat(depth) + ']'.repeat(depth);
    const err = throws(() => YamlFormat.parse(yaml), null, `depth=${depth} 应该报错`);
    ok(err instanceof sandbox.window.JsonParser.JsonError,
       `depth=${depth} 抛的是 ${err.constructor.name}: ${err.message}`);
    ok(/嵌套层数超过上限/.test(err.message), `depth=${depth}: ${err.message}`);
  }
});

test('块式深层嵌套也受限制保护', () => {
  const depth = 3000;
  const lines = [];
  for (let i = 0; i < depth; i++) lines.push(' '.repeat(i * 2) + 'k:');
  lines.push(' '.repeat(depth * 2) + '1');
  const err = throws(() => YamlFormat.parse(lines.join('\n')));
  ok(!(err instanceof RangeError), `抛的是 RangeError: ${err.message}`);
});

test('序列化 1000 层嵌套不爆栈', () => {
  const depth = 1000;
  const node = YamlFormat.parse('['.repeat(depth) + ']'.repeat(depth)).value;
  ok(YamlFormat.serialize(node, { flow: true }).length > depth);
  ok(YamlFormat.serialize(node).length > 0);
});

/* ══ 20. 真实配置文件形态 ═════════════════════════════ */

test('docker-compose 风格', () => {
  const yaml = [
    'version: "3.8"',
    'services:',
    '  web:',
    '    image: nginx:latest',
    '    ports:',
    '      - "80:80"',
    '      - "443:443"',
    '    environment:',
    '      - NODE_ENV=production',
    '    depends_on:',
    '      - db',
    '  db:',
    '    image: postgres:14',
    '    volumes:',
    '      - pgdata:/var/lib/postgresql/data',
    'volumes:',
    '  pgdata:',
  ].join('\n');

  const value = load(yaml);
  eq(value.version, '3.8');
  eq(value.services.web.image, 'nginx:latest');
  eq(value.services.web.ports, ['80:80', '443:443']);
  eq(value.services.db.image, 'postgres:14');
  eq(value.volumes, { pgdata: null });
});

test('GitHub Actions 风格', () => {
  const yaml = [
    'name: CI',
    'on:',
    '  push:',
    '    branches: [main]',
    '  pull_request:',
    'jobs:',
    '  test:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - name: Run tests',
    '        run: |',
    '          npm ci',
    '          npm test',
    '        env:',
    '          CI: true',
  ].join('\n');

  const value = load(yaml);
  eq(value.name, 'CI');
  eq(value.on.push.branches, ['main']);
  eq(value.on.pull_request, null);
  eq(value.jobs.test.steps.length, 2);
  eq(value.jobs.test.steps[1].run, 'npm ci\nnpm test\n');
  eq(value.jobs.test.steps[1].env, { CI: true });
});

test('Kubernetes 风格（多文档）', () => {
  const yaml = [
    'apiVersion: v1',
    'kind: Service',
    'metadata:',
    '  name: web',
    'spec:',
    '  ports:',
    '    - port: 80',
    '      targetPort: 8080',
    '---',
    'apiVersion: apps/v1',
    'kind: Deployment',
    'metadata:',
    '  name: web',
  ].join('\n');

  const value = load(yaml);
  eq(value.length, 2);
  eq(value[0].kind, 'Service');
  eq(value[0].spec.ports[0], { port: 80, targetPort: 8080 });
  eq(value[1].kind, 'Deployment');
});

test('带锚点的 CI 配置', () => {
  const yaml = [
    'defaults: &defaults',
    '  image: node:20',
    '  cache: true',
    'jobs:',
    '  build:',
    '    <<: *defaults',
    '    script: npm run build',
    '  test:',
    '    <<: *defaults',
    '    cache: false',
    '    script: npm test',
  ].join('\n');

  const value = load(yaml);
  eq(value.jobs.build, { image: 'node:20', cache: true, script: 'npm run build' });
  eq(value.jobs.test, { image: 'node:20', cache: false, script: 'npm test' });
});

test('这些配置都能往返', () => {
  const yaml = [
    'version: "3.8"',
    'services:',
    '  web:',
    '    image: nginx',
    '    ports:',
    '      - "80:80"',
    '    command: |',
    '      nginx -g',
    '      daemon off;',
  ].join('\n');

  const once = roundtrip(yaml);
  eq(load(once), load(yaml), `往返后语义变了\n${once}`);
  eq(roundtrip(once), once, '二次序列化不稳定');
});

/* ══ 21. 裸标量折行 ═══════════════════════════════════ */

test('裸标量折行连成一个空格', () => {
  eq(load('a: first\n  second'), { a: 'first second' });
});

test('裸标量折行遇到空行变换行', () => {
  eq(load('a: first\n\n  second'), { a: 'first\nsecond' });
});

test('折行不会吞掉下一个键', () => {
  eq(load('a: text\nb: 1'), { a: 'text', b: 1 });
});

test('折行不会吞掉同级的序列项', () => {
  eq(load('- text\n- other'), ['text', 'other']);
});

test('顶层裸标量折行', () => {
  eq(load('long text\ncontinues here'), 'long text continues here');
});

/* ── 汇总 ─────────────────────────────────────────────── */

const total = pass + failures.length;

if (failures.length) {
  console.log('');
  for (const { name, err } of failures) {
    console.log(`✗ ${name}`);
    console.log(String(err.message).split('\n').map((l) => '    ' + l).join('\n'));
    console.log('');
  }
}

console.log(`${pass}/${total} 通过${failures.length ? `，${failures.length} 失败` : ''}`);
process.exit(failures.length ? 1 : 0);
