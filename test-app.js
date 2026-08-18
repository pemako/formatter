/**
 * 应用层集成测试：JSON/YAML 双格式的 UI 行为。
 * 需要 jsdom：npm install --no-save jsdom
 */
'use strict';

let JSDOM;
try {
  ({ JSDOM } = require('jsdom'));
} catch (_) {
  console.error('本文件需要 jsdom。先安装：\n\n  npm install --no-save jsdom\n');
  process.exit(2);
}

const fs = require('fs');
const path = require('path');
const assert = require('assert');

/* ── 起一个完整页面 ───────────────────────────────────── */

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

// 不给 resources 选项：index.html 里的 <script src> 相对路径 jsdom 不会去取，
// 下面手动按同样顺序注入。给了 resources 反而会让脚本执行被挂起。
const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  url: 'http://localhost/',
});

const { window } = dom;

// jsdom 缺的几个浏览器 API，补空桩；都不在本文件的断言范围内。
// matchMedia 必须无条件覆盖：jsdom 提供了这个属性但调用会抛，
// 而 app.js 在 loadPrefs 里就会用到它。
window.Element.prototype.scrollIntoView = function () {};
window.HTMLElement.prototype.setPointerCapture = function () {};
window.HTMLElement.prototype.releasePointerCapture = function () {};
window.matchMedia = () => ({
  matches: false, addEventListener() {}, removeEventListener() {},
});
window.URL.createObjectURL = () => 'blob:stub';
window.URL.revokeObjectURL = () => {};

// 按 index.html 里的顺序注入脚本
for (const file of ['parser.js', 'formatter.js', 'yaml.js', 'tree.js', 'app.js']) {
  const code = fs.readFileSync(path.join(__dirname, file), 'utf8');
  const script = window.document.createElement('script');
  script.textContent = code;
  window.document.body.appendChild(script);
}

const $ = (id) => window.document.getElementById(id);

/* ── 迷你断言框架 ─────────────────────────────────────── */

let pass = 0;
const failures = [];
const queue = [];

/** 测试可以返回 Promise；按登记顺序依次执行。 */
function test(name, fn) {
  queue.push({ name, fn });
}

async function runAll() {
  for (const { name, fn } of queue) {
    try {
      await fn();
      pass++;
    } catch (err) {
      failures.push({ name, err });
    }
  }
}

/** 轮询等待条件成立，用于等防抖之类的异步行为。 */
function waitFor(cond, timeout) {
  const limit = timeout || 2000;
  const start = Date.now();
  return new Promise((resolve, reject) => {
    (function poll() {
      if (cond()) return resolve();
      if (Date.now() - start > limit) return reject(new Error('等待超时'));
      setTimeout(poll, 10);
    })();
  });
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

/**
 * 等忙碌状态退掉。
 * 内容超过 1 MB 时，格式化/切格式会先让出一帧显示忙碌指示再干活，
 * 所以大文件的用例必须等它落定，否则读到的是中间态。
 */
function settle() {
  return waitFor(() => !window.document.body.classList.contains('is-busy'), 10000);
}

/* ── 操作辅助 ─────────────────────────────────────────── */

const click = (id) => $(id).dispatchEvent(new window.Event('click', { bubbles: true }));

function clickSeg(format) {
  const btn = window.document.querySelector(`#output-format .seg-btn[data-format="${format}"]`);
  btn.dispatchEvent(new window.Event('click', { bubbles: true }));
}

function setInput(text) {
  $('input').value = text;
}

function setSelect(id, value) {
  $(id).value = value;
  $(id).dispatchEvent(new window.Event('change', { bubbles: true }));
}

/** 输入 text，选好格式，点格式化，返回文本视图里的纯文本输出。 */
function run(text, opts) {
  const options = opts || {};
  setInput(text);
  if (options.inFormat) $('input-format').value = options.inFormat;
  if (options.outFormat) clickSeg(options.outFormat);
  click('btn-format');

  // 文本视图才有纯文本；树形视图下用 state 里存的 formatted
  clickTab('text');
  return $('output-code').textContent;
}

function clickTab(view) {
  const tab = window.document.querySelector(`.tab[data-view="${view}"]`);
  tab.dispatchEvent(new window.Event('click', { bubbles: true }));
}

const status = () => ({
  state: $('statusbar').dataset.state,
  badge: $('status-badge').textContent,
  message: $('status-message').textContent,
});

/* ══ 1. 页面装载 ══════════════════════════════════════ */

test('四个模块都挂上了 window', () => {
  ok(window.JsonParser, 'JsonParser 缺失');
  ok(window.JsonFormatter, 'JsonFormatter 缺失');
  ok(window.YamlFormat, 'YamlFormat 缺失');
  ok(window.JsonTree, 'JsonTree 缺失');
});

test('新增的控件都在 DOM 里', () => {
  ok($('input-format'), 'input-format 缺失');
  ok($('output-format'), 'output-format 缺失');
  eq(window.document.querySelectorAll('#output-format .seg-btn').length, 2);
});

test('初始状态是 JSON 输出', () => {
  const active = window.document.querySelector('#output-format .seg-btn.is-active');
  eq(active.dataset.format, 'json');
});

/* ══ 2. JSON 输入 ═════════════════════════════════════ */

test('JSON 输入 → JSON 输出', () => {
  eq(run('{"a":1,"b":[1,2]}', { inFormat: 'json', outFormat: 'json' }),
     '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
  eq(status().state, 'ok');
});

test('JSON 输入 → YAML 输出（转换）', () => {
  eq(run('{"a":1,"b":[1,2]}', { inFormat: 'json', outFormat: 'yaml' }),
     'a: 1\nb:\n  - 1\n  - 2');
  eq(status().state, 'ok');
  ok(/JSON → YAML/.test(status().message), status().message);
});

test('JSON 语法错误报出行列且带格式名', () => {
  setInput('{"a": bad}');
  $('input-format').value = 'json';
  click('btn-format');
  eq(status().state, 'error');
  ok(/JSON 第 1 行/.test(status().message), status().message);
});

/* ══ 3. YAML 输入 ═════════════════════════════════════ */

test('YAML 输入 → JSON 输出（转换）', () => {
  eq(run('a: 1\nb:\n  - 1\n  - 2', { inFormat: 'yaml', outFormat: 'json' }),
     '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
  ok(/YAML → JSON/.test(status().message), status().message);
});

test('YAML 输入 → YAML 输出（重排）', () => {
  eq(run('a:   1\nb: [1,2]', { inFormat: 'yaml', outFormat: 'yaml' }),
     'a: 1\nb:\n  - 1\n  - 2');
});

test('YAML 语法错误报出行列且带格式名', () => {
  setInput('a: 1\n\tb: 2');
  $('input-format').value = 'yaml';
  click('btn-format');
  eq(status().state, 'error');
  ok(/YAML 第 2 行/.test(status().message), status().message);
});

test('YAML 警告显示在状态栏', () => {
  setInput('country: NO');
  $('input-format').value = 'yaml';
  click('btn-format');
  eq(status().state, 'warn');
  ok(/1\.1 会当成布尔值/.test(status().message), status().message);
});

/* ══ 4. 自动识别 ══════════════════════════════════════ */

test('自动识别：JSON', () => {
  setInput('{"a": 1}');
  setSelect('input-format', 'auto');
  click('btn-format');
  eq(status().state, 'ok');
  ok(/JSON/.test(status().message), status().message);
});

test('自动识别：块式 YAML', () => {
  setInput('a: 1\nb: 2');
  setSelect('input-format', 'auto');
  click('btn-format');
  eq(status().state, 'ok');
  ok(/YAML/.test(status().message), status().message);
});

test('自动识别：带注释的 YAML（{ 开头也能认出）', () => {
  setInput('# 说明\n{a: 1}');
  setSelect('input-format', 'auto');
  click('btn-format');
  eq(status().state, 'ok');
  ok(/YAML/.test(status().message), status().message);
});

test('自动识别：多文档 YAML', () => {
  setInput('---\na: 1\n---\nb: 2');
  setSelect('input-format', 'auto');
  click('btn-format');
  ok(status().state === 'ok' || status().state === 'warn', status().message);
});

test('自动识别：单引号的类 JSON 交给 YAML 处理', () => {
  setInput("{'a': 1}");
  setSelect('input-format', 'auto');
  click('btn-format');
  eq(status().state, 'ok');
});

/* ══ 5. 输出格式切换 ══════════════════════════════════ */

test('切换输出格式会重渲染，不用重新解析', () => {
  const json = run('{"a":1}', { inFormat: 'json', outFormat: 'json' });
  eq(json, '{\n  "a": 1\n}');

  clickSeg('yaml');
  clickTab('text');
  eq($('output-code').textContent, 'a: 1');

  clickSeg('json');
  clickTab('text');
  eq($('output-code').textContent, '{\n  "a": 1\n}');
});

test('切换输出格式后 is-active 只有一个', () => {
  clickSeg('yaml');
  eq(window.document.querySelectorAll('#output-format .seg-btn.is-active').length, 1);
  clickSeg('json');
  eq(window.document.querySelectorAll('#output-format .seg-btn.is-active').length, 1);
});

/* ══ 6. 压缩 ══════════════════════════════════════════ */

test('JSON 压缩成一行', () => {
  setInput('{"a": 1, "b": [1, 2]}');
  $('input-format').value = 'json';
  clickSeg('json');
  click('btn-minify');
  eq($('output-code').textContent, '{"a":1,"b":[1,2]}');
  eq($('status-badge').textContent, '已压缩');
});

test('YAML 压缩用流式写法', () => {
  setInput('a: 1\nb:\n  - 1\n  - 2');
  $('input-format').value = 'yaml';
  clickSeg('yaml');
  click('btn-minify');
  eq($('output-code').textContent, '{a: 1, b: [1, 2]}');
  eq($('status-badge').textContent, '已压缩');
});

test('YAML 压缩的结果能被读回来', () => {
  const compact = $('output-code').textContent;
  const back = window.YamlFormat.parse(compact).value;
  eq(window.JsonFormatter.serialize(back, { indent: '' }), '{"a":1,"b":[1,2]}');
});

/* ══ 7. 缩进与排序 ════════════════════════════════════ */

test('缩进设置对 YAML 生效', () => {
  run('{"a":{"b":1}}', { inFormat: 'json', outFormat: 'yaml' });
  setSelect('indent-select', '4');
  clickTab('text');
  eq($('output-code').textContent, 'a:\n    b: 1');
  setSelect('indent-select', '2');
});

test('Tab 缩进时 YAML 退回 2 空格（YAML 不能用 Tab）', () => {
  run('{"a":{"b":1}}', { inFormat: 'json', outFormat: 'yaml' });
  setSelect('indent-select', 'tab');
  clickTab('text');
  eq($('output-code').textContent, 'a:\n  b: 1');
  setSelect('indent-select', '2');
});

test('排序键对 YAML 生效', () => {
  run('{"b":1,"a":2}', { inFormat: 'json', outFormat: 'yaml' });
  $('sort-keys').checked = true;
  $('sort-keys').dispatchEvent(new window.Event('change', { bubbles: true }));
  clickTab('text');
  eq($('output-code').textContent, 'a: 2\nb: 1');
  $('sort-keys').checked = false;
  $('sort-keys').dispatchEvent(new window.Event('change', { bubbles: true }));
});

/* ══ 8. 修复 / 重排 ══════════════════════════════════ */

test('JSON 修复把结果写回输入框', () => {
  setInput("{'a': 1, b: 2,}");
  setSelect('input-format', 'json');
  click('btn-repair');
  eq($('input').value, '{\n  "a": 1,\n  "b": 2\n}');
  eq($('status-badge').textContent, '已修复');
});

test('YAML 重排写回的仍是 YAML，不会变成 JSON', () => {
  setInput('a:    1\nb:\n- 1\n- 2');
  setSelect('input-format', 'yaml');
  clickSeg('json');           // 输出格式是 JSON，但输入框不该被换成 JSON
  click('btn-repair');
  eq($('input').value, 'a: 1\nb:\n  - 1\n  - 2');
});

test('YAML 重排后输出面板仍按输出格式渲染', () => {
  clickTab('text');
  eq($('output-code').textContent, '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
});

/* ══ 9. 树形视图与搜索 ═══════════════════════════════ */

test('YAML 输入也能渲染树形视图', () => {
  setInput('server:\n  host: localhost\n  ports:\n    - 80\n    - 443');
  setSelect('input-format', 'yaml');
  click('btn-format');
  clickTab('tree');

  const text = $('view-tree').textContent;
  ok($('view-tree').querySelectorAll('.node').length > 0, '树形视图没渲染出节点');
  ok(text.includes('server'), text);
  ok(text.includes('localhost'), text);
});

/**
 * 搜索框有 200ms 防抖，所以这里要等一下再断言。
 * 用真实的 input 事件走完整链路，才算验证了 app 层的接线。
 */
test('YAML 输入的树形视图可以搜索', () => {
  $('tree-search').value = 'localhost';
  $('tree-search').dispatchEvent(new window.Event('input', { bubbles: true }));
  return waitFor(() => $('search-count').textContent !== '').then(() => {
    ok(/1/.test($('search-count').textContent), $('search-count').textContent);
    ok($('view-tree').querySelectorAll('mark.hit').length >= 1, '没有高亮命中');
  });
});

test('统计信息对 YAML 输入也正确', () => {
  ok(/深度/.test($('output-stats').textContent), $('output-stats').textContent);
  ok(/对象 2/.test($('output-stats').textContent), $('output-stats').textContent);
});

/* ══ 10. 示例与清空 ══════════════════════════════════ */

test('示例能载入并格式化', () => {
  setSelect('input-format', 'auto');
  clickSeg('json');
  click('btn-sample');
  ok($('input').value.length > 100);
  eq(status().state, 'ok');
});

test('示例转成 YAML 后能读回来，语义不变', () => {
  clickSeg('yaml');
  clickTab('text');
  const yamlText = $('output-code').textContent;

  const viaYaml = window.YamlFormat.parse(yamlText).value;
  const direct = window.JsonParser.parse($('input').value).value;
  eq(window.JsonFormatter.serialize(viaYaml, { indent: '' }),
     window.JsonFormatter.serialize(direct, { indent: '' }));
});

test('清空后回到就绪状态', () => {
  click('btn-clear');
  eq($('input').value, '');
  eq(status().state, 'idle');
});

/* ══ 11. 大文件降级 ══════════════════════════════════ */

test('超过高亮阈值时退回纯文本，不生成海量 span', async () => {
  // 造一个 > 2MB 的输出：高亮会膨胀 5 倍，真上 innerHTML 会产生几十万个元素
  const rows = [];
  for (let i = 0; i < 30000; i++) {
    rows.push(`{"id":${i},"name":"用户 ${i}","email":"user${i}@example.com",` +
              `"note":"一段足够长的备注文本，用来把格式化后的体积推过阈值 ${i}"}`);
  }
  const big = `[${rows.join(',')}]`;

  setInput(big);
  setSelect('input-format', 'json');
  clickSeg('json');
  await settle();
  click('btn-format');
  await settle();
  eq(status().state, 'ok');

  clickTab('text');
  await settle();
  const code = $('output-code');
  // 格式化（缩进 2）后的输出才是判断依据，它比输入大不少
  ok(code.textContent.length > 2 * 1024 * 1024,
     `格式化输出只有 ${code.textContent.length} 字节，没触发降级`);
  eq(code.querySelectorAll('span').length, 0, '大文件不该生成高亮 span');
});

test('大文件转 YAML 也走同样的降级路径', async () => {
  clickSeg('yaml');
  await settle();
  clickTab('text');
  await settle();
  const code = $('output-code');
  ok(code.textContent.length > 1024 * 1024,
     `输出只有 ${code.textContent.length} 字节`);
  eq(code.querySelectorAll('span').length, 0, '大文件不该生成高亮 span');
});

test('小文件仍然有高亮', async () => {
  click('btn-clear');
  await settle();
  eq(run('{"a":1}', { inFormat: 'json', outFormat: 'json' }), '{\n  "a": 1\n}');
  ok($('output-code').querySelectorAll('span').length > 0, '小文件应该有高亮 span');
});

/* ══ 12. 空输入与边界 ════════════════════════════════ */

test('空输入不报错', () => {
  setInput('');
  click('btn-format');
  eq(status().state, 'idle');
});

test('只有空白的输入不报错', () => {
  setInput('   \n  \n');
  click('btn-format');
  eq(status().state, 'idle');
});

test('顶层标量两种格式都能输出', () => {
  eq(run('42', { inFormat: 'yaml', outFormat: 'json' }), '42');
  eq(run('42', { inFormat: 'yaml', outFormat: 'yaml' }), '42');
});

test('空对象与空数组', () => {
  eq(run('{"a":{},"b":[]}', { inFormat: 'json', outFormat: 'yaml' }), 'a: {}\nb: []');
});

/* ── 汇总 ─────────────────────────────────────────────── */

runAll().then(() => {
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
});
