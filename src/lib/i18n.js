/**
 * 界面文案的多语言。
 *
 * 只覆盖界面文本（按钮、标签、状态栏、提示）。解析器的错误与警告
 * （parser.js / yaml.js 里那 108 处）仍是中文 —— 那些多半带模板插值，
 * 要拆成带参数的词条才行，量大且容易出错，等真有需要再做。
 *
 * 取词用 t('key', { 参数 })，词条里写 {参数名}：
 *   t('toast.loaded', { name: 'a.json' })  →  已载入 a.json
 *
 * 语言选择顺序：用户手动选过的 > 浏览器语言 > 中文。
 */

const STORAGE_KEY = 'formatter-lang'

/** 支持的语言，顺序决定切换按钮的循环顺序。 */
export const LANGS = [
  { code: 'zh-CN', label: '中文' },
  { code: 'en', label: 'EN' },
]

const dict = {
  'zh-CN': {
    /* 顶栏 */
    'app.title': 'JSON / YAML Formatter — 格式化 / 校验 / 压缩 / 互转',
    'app.desc':
      '在线 JSON 与 YAML 格式化、校验、压缩、树形浏览与互相转换工具。',
    'top.indent': '缩进',
    'top.indent.2': '2 空格',
    'top.indent.3': '3 空格',
    'top.indent.4': '4 空格',
    'top.indent.tab': 'Tab',
    'top.sortKeys': '排序键',
    'top.sortKeys.title': '按字典序排序对象的键',
    'top.theme.toDark': '切换到暗色主题',
    'top.theme.toLight': '切换到亮色主题',
    'top.lang.title': '切换语言 / Switch language',

    /* 面板 */
    'pane.input': '输入',
    'pane.output': '输出',
    'pane.format.auto': '自动识别',
    'pane.format.title': '留空则按内容自动判断',

    /* 按钮 */
    'btn.format': '格式化',
    'btn.format.title': '格式化 (Ctrl+Enter)',
    'btn.minify': '压缩',
    'btn.minify.title': '压缩为一行',
    'btn.validate': '校验',
    'btn.validate.title': '仅校验',
    'btn.repair': '修复',
    'btn.repair.title': '尝试修复单引号、尾随逗号、注释等常见问题',
    'btn.sample': '示例',
    'btn.upload': '打开文件',
    'btn.clear': '清空',
    'btn.expand': '全部展开',
    'btn.collapse': '全部折叠',
    'btn.copy': '复制',
    'btn.download': '下载',

    /* 视图与搜索 */
    'tab.tree': '树形视图',
    'tab.text': '文本',
    'search.placeholder': '搜索键或值…',
    'search.prev': '上一个',
    'search.next': '下一个',
    'search.none': '无结果',
    'search.count': '{n} 个结果',
    'search.position': '{i} / {n}',

    /* 编辑器 */
    'editor.placeholder':
      '在此粘贴 JSON 或 YAML，或拖拽 .json / .yaml 文件到这里…',
    'editor.dropHint': '松开鼠标以载入文件',

    /* 占位提示 */
    'placeholder.title': '格式化后的结果会显示在这里。',
    'placeholder.hint': '粘贴 JSON 或 YAML 后按 {key}，或点击「格式化」。',
    'placeholder.convert': '输出格式可在右上角切换，两种格式可以互相转换。',

    /* 状态栏徽标 */
    'badge.idle': '就绪',
    'badge.valid': '有效',
    'badge.invalid': '无效',
    'badge.warn': '有警告',
    'badge.busy': '处理中',
    'badge.reading': '读取中',
    'badge.minified': '已压缩',
    'badge.repaired': '已修复',
    'badge.cantRepair': '无法修复',
    'badge.tooLarge': '文件过大',
    'badge.readFailed': '读取失败',
    'badge.partialExpand': '已部分展开',

    /* 状态栏消息 */
    'status.waiting': '等待输入',
    'status.ok': '{verb}成功，{conv} 语法正确',
    'status.warnFirst': '第 {line} 行：{message}{more}',
    'status.warnMore': '（共 {n} 处）',
    'status.error': '{format} 第 {line} 行 第 {column} 列：{message}',
    'status.validOk':
      '{format} 语法正确 · 深度 {depth} · {objects} 个对象 · {arrays} 个数组 · {keys} 个键',
    'status.minified': '{before} → {after}，减少 {percent}%',
    'status.repaired': '修复了 {n} 处问题：{detail}',
    'status.noRepairNeeded': '未发现需要修复的问题',
    'status.tooLarge': '{size} 超过 {limit} 上限',
    'status.readFailed': '无法读取 {name}',
    'status.reading': '正在读取 {name}（{size}）…',
    'status.parsing': '正在解析 {name}…',
    'status.outAs': '输出为 {to}',
    'status.converted': '已转换为 {to}（输入是 {from}）',
    'status.partialExpand':
      '内容过大，只展开了前 {n} 个分支；用搜索或手动点开可以看其余部分',
    'status.jump': '跳转到出错位置',

    /* 忙碌提示 */
    'busy.parse': '正在解析并格式化…',
    'busy.minify': '正在压缩…',
    'busy.validate': '正在校验…',
    'busy.layout': '正在排版…',
    'busy.expand': '正在展开…',
    'busy.collapse': '正在折叠…',
    'busy.convert': '正在转换为 {to}…',

    /* 动词（拼进 status.ok） */
    'verb.format': '格式化',
    'verb.validate': '校验',

    /* toast */
    'toast.copied': '已复制到剪贴板',
    'toast.copyFailed': '复制失败，请手动选择文本',
    'toast.copiedPath': '已复制路径 {path}',
    'toast.downloading': '已开始下载 {name}',
    'toast.loaded': '已载入 {name}',
    'toast.nothingToCopy': '没有可复制的内容',
    'toast.nothingToDownload': '没有可下载的内容',
    'toast.nothingToRepair': '没有内容可修复',
    'toast.nothingToExpand': '没有内容可展开',
    'toast.repairedN': '已修复 {n} 处问题',
    'toast.noRepairNeeded': '无需修复',
    'toast.reformatted': '已重新排版',
    'toast.expanded': '已展开 {n} 个分支',
    'toast.partialExpand': '内容过大，已部分展开',
    'toast.outAs': '输出为 {to}',
    'toast.converted': '已转换为 {to}（输入是 {from}）',

    /* 统计 */
    'stats.input': '{lines} 行 · {chars} 字符 · {size}',
    'stats.output':
      '{size} · 深度 {depth} · 对象 {objects} · 数组 {arrays} · 键 {keys} · 字符串 {strings} · 数字 {numbers} · 布尔 {booleans} · null {nulls}',

    'a11y.outFormat': '输出格式',

    /* 树形视图内部（tree.js 运行时生成，语言切换后需要重画） */
    'tree.keys': ' {n} 个键 ',
    'tree.items': ' {n} 项 ',
    'tree.copyPath': '复制路径',
    'tree.more': '显示更多（还有 {n} 条）',

    /* 对比模式 */
    'mode.format': '格式化',
    'mode.format.title': '格式化 / 校验单份内容',
    'mode.diff': '对比',
    'mode.diff.title': '比较两份内容的结构差异',
    'pane.inputA': '原内容',
    'pane.inputB': '新内容',
    'pane.diffResult': '差异',
    'tab.diff': '差异树',
    'tab.diffText': '文本',
    'btn.diffPrev': '上一个差异',
    'btn.diffNext': '下一个差异',
    'btn.diffOnly': '只看差异',
    'btn.diffOnly.title': '隐藏没有差异的部分',
    'btn.split': '分栏',
    'btn.split.title': '左右两列显示：左边改动前，右边改动后',
    'btn.swap': '交换',
    'btn.swap.title': '交换两侧内容',
    'diff.was': '（原 {what}）',
    'diff.placeholderA': '把原内容贴在这里',
    'diff.placeholderB': '把新内容贴在这里',
    'diff.hint': '两侧都填好后点「对比」。JSON 与 YAML 可以混着比。',
    'diff.identical': '两侧结构完全相同',
    'diff.identicalFormat': '两侧数据相同，只有写法不同（{n} 处）',
    'diff.count': '{n} 处差异',
    'diff.summary': '新增 {added} · 删除 {removed} · 修改 {changed}',
    'diff.summaryFormat': '{base} · 仅写法不同 {format}',
    'diff.degraded':
      '有 {n} 个超大数组改按位置比对，插入或删除可能被算成多处改动',
    'diff.needBoth': '两侧都要有内容才能对比',
    'diff.errorA': '原内容解析失败：{msg}',
    'diff.errorB': '新内容解析失败：{msg}',
    'diff.jumpHint': '第 {i} / {n} 处',
    'diff.jumpHidden':
      '这一处不在当前显示的范围内，用「只看差异」收窄范围后再跳转',
    'diff.noDiffToJump': '没有差异可跳转',
    'diff.splitTruncated': '⋯ 还有 {n} 行未显示，用「只看差异」收窄范围',
    'badge.diff': '对比',
    'badge.same': '相同',
    'placeholder.diffTitle': '两侧内容的差异会显示在这里。',
    'placeholder.diffHint':
      '按结构比较而不是按行比较，所以键序和缩进不同不会被当成差异。',
    'toast.swapped': '已交换两侧内容',
  },

  en: {
    'app.title': 'JSON / YAML Formatter — format, validate, minify, convert',
    'app.desc':
      'Online JSON and YAML formatter, validator, minifier, tree viewer and converter.',
    'top.indent': 'Indent',
    'top.indent.2': '2 spaces',
    'top.indent.3': '3 spaces',
    'top.indent.4': '4 spaces',
    'top.indent.tab': 'Tab',
    'top.sortKeys': 'Sort keys',
    'top.sortKeys.title': 'Sort object keys alphabetically',
    'top.theme.toDark': 'Switch to dark theme',
    'top.theme.toLight': 'Switch to light theme',
    'top.lang.title': '切换语言 / Switch language',

    'pane.input': 'Input',
    'pane.output': 'Output',
    'pane.format.auto': 'Auto-detect',
    'pane.format.title': 'Leave on auto to detect from content',

    'btn.format': 'Format',
    'btn.format.title': 'Format (Ctrl+Enter)',
    'btn.minify': 'Minify',
    'btn.minify.title': 'Collapse to one line',
    'btn.validate': 'Validate',
    'btn.validate.title': 'Validate only',
    'btn.repair': 'Repair',
    'btn.repair.title':
      'Fix common issues: single quotes, trailing commas, comments',
    'btn.sample': 'Sample',
    'btn.upload': 'Open file',
    'btn.clear': 'Clear',
    'btn.expand': 'Expand all',
    'btn.collapse': 'Collapse all',
    'btn.copy': 'Copy',
    'btn.download': 'Download',

    'tab.tree': 'Tree',
    'tab.text': 'Text',
    'search.placeholder': 'Search keys or values…',
    'search.prev': 'Previous',
    'search.next': 'Next',
    'search.none': 'No results',
    'search.count': '{n} results',
    'search.position': '{i} / {n}',

    'editor.placeholder':
      'Paste JSON or YAML here, or drop a .json / .yaml file…',
    'editor.dropHint': 'Release to load the file',

    'placeholder.title': 'Formatted output appears here.',
    'placeholder.hint': 'Paste JSON or YAML, then press {key} or click Format.',
    'placeholder.convert':
      'Switch the output format in the top right — the two convert both ways.',

    'badge.idle': 'Ready',
    'badge.valid': 'Valid',
    'badge.invalid': 'Invalid',
    'badge.warn': 'Warnings',
    'badge.busy': 'Working',
    'badge.reading': 'Reading',
    'badge.minified': 'Minified',
    'badge.repaired': 'Repaired',
    'badge.cantRepair': "Can't repair",
    'badge.tooLarge': 'File too large',
    'badge.readFailed': 'Read failed',
    'badge.partialExpand': 'Partly expanded',

    'status.waiting': 'Waiting for input',
    'status.ok': '{verb} succeeded — {conv} syntax is valid',
    'status.warnFirst': 'Line {line}: {message}{more}',
    'status.warnMore': ' ({n} total)',
    'status.error': '{format} line {line}, column {column}: {message}',
    'status.validOk':
      '{format} syntax valid · depth {depth} · {objects} objects · {arrays} arrays · {keys} keys',
    'status.minified': '{before} → {after}, {percent}% smaller',
    'status.repaired': 'Fixed {n} issues: {detail}',
    'status.repaired.one': 'Fixed {n} issue: {detail}',
    'status.noRepairNeeded': 'Nothing needed repairing',
    'status.tooLarge': '{size} exceeds the {limit} limit',
    'status.readFailed': 'Could not read {name}',
    'status.reading': 'Reading {name} ({size})…',
    'status.parsing': 'Parsing {name}…',
    'status.outAs': 'Output as {to}',
    'status.converted': 'Converted to {to} (input was {from})',
    'status.partialExpand':
      'Content is large — only the first {n} branches were expanded. Use search or expand manually for the rest.',
    'status.jump': 'Jump to error',

    'busy.parse': 'Parsing and formatting…',
    'busy.minify': 'Minifying…',
    'busy.validate': 'Validating…',
    'busy.layout': 'Laying out…',
    'busy.expand': 'Expanding…',
    'busy.collapse': 'Collapsing…',
    'busy.convert': 'Converting to {to}…',

    'verb.format': 'Format',
    'verb.validate': 'Validation',

    'toast.copied': 'Copied to clipboard',
    'toast.copyFailed': 'Copy failed — select the text manually',
    'toast.copiedPath': 'Copied path {path}',
    'toast.downloading': 'Downloading {name}',
    'toast.loaded': 'Loaded {name}',
    'toast.nothingToCopy': 'Nothing to copy',
    'toast.nothingToDownload': 'Nothing to download',
    'toast.nothingToRepair': 'Nothing to repair',
    'toast.nothingToExpand': 'Nothing to expand',
    'toast.repairedN': 'Fixed {n} issues',
    'toast.noRepairNeeded': 'Nothing to repair',
    'toast.reformatted': 'Reformatted',
    'toast.expanded': 'Expanded {n} branches',
    'toast.partialExpand': 'Content is large — expanded partly',
    'toast.outAs': 'Output as {to}',
    'toast.converted': 'Converted to {to} (input was {from})',

    'stats.input': '{lines} lines · {chars} chars · {size}',
    'stats.output':
      '{size} · depth {depth} · objects {objects} · arrays {arrays} · keys {keys} · strings {strings} · numbers {numbers} · booleans {booleans} · null {nulls}',

    'a11y.outFormat': 'Output format',

    /* 树形视图内部 */
    'tree.keys': ' {n} keys ',
    'tree.keys.one': ' {n} key ',
    'tree.items': ' {n} items ',
    'tree.items.one': ' {n} item ',
    'tree.copyPath': 'Copy path',
    'tree.more': 'Show more ({n} left)',

    /* 对比模式 */
    'mode.format': 'Format',
    'mode.format.title': 'Format and validate a single document',
    'mode.diff': 'Compare',
    'mode.diff.title': 'Compare the structure of two documents',
    'pane.inputA': 'Original',
    'pane.inputB': 'Changed',
    'pane.diffResult': 'Diff',
    'tab.diff': 'Diff tree',
    'tab.diffText': 'Text',
    'btn.diffPrev': 'Previous difference',
    'btn.diffNext': 'Next difference',
    'btn.diffOnly': 'Differences only',
    'btn.diffOnly.title': 'Hide everything that matches',
    'btn.split': 'Split',
    'btn.split.title':
      'Two columns: original on the left, changed on the right',
    'btn.swap': 'Swap',
    'btn.swap.title': 'Swap the two sides',
    'diff.was': ' (was {what})',
    'diff.placeholderA': 'Paste the original here',
    'diff.placeholderB': 'Paste the changed version here',
    'diff.hint':
      'Fill both sides, then hit Compare. You can mix JSON and YAML.',
    'diff.identical': 'Both sides are structurally identical',
    'diff.identicalFormat':
      'Same data on both sides — only the notation differs ({n})',
    'diff.count': '{n} differences',
    'diff.count.one': '{n} difference',
    'diff.summary': '{added} added · {removed} removed · {changed} changed',
    'diff.summaryFormat': '{base} · {format} notation-only',
    'diff.degraded':
      '{n} very large arrays were compared by position — inserts and deletes may show up as several changes',
    'diff.needBoth': 'Both sides need content before comparing',
    'diff.errorA': 'Original failed to parse: {msg}',
    'diff.errorB': 'Changed version failed to parse: {msg}',
    'diff.jumpHint': '{i} of {n}',
    'diff.jumpHidden':
      'This difference is outside the rows currently shown — use "Differences only" to narrow it down',
    'diff.noDiffToJump': 'No differences to jump to',
    'diff.splitTruncated':
      '⋯ {n} more rows not shown — use "Differences only" to narrow it down',
    'badge.diff': 'Diff',
    'badge.same': 'Same',
    'placeholder.diffTitle': 'Differences between the two sides show up here.',
    'placeholder.diffHint':
      'Compared by structure rather than line by line, so a different key order or indentation is not treated as a difference.',
    'toast.swapped': 'Swapped the two sides',
  },
}

/** 当前语言。 */
let current = detect()

/**
 * 决定初始语言：用户选过的优先，其次浏览器语言，最后中文。
 * navigator.language 可能是 'zh'、'zh-CN'、'zh-TW'、'en-US'，
 * 所以只看前缀。
 */
function detect() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved && dict[saved]) return saved
  } catch (_) {
    /* 隐私模式下读不到，忽略 */
  }
  const nav = (navigator.language || '').toLowerCase()
  if (nav.startsWith('zh')) return 'zh-CN'
  if (nav) return 'en'
  return 'zh-CN'
}

export const getLang = () => current

/** 切换语言并记住选择。 */
export function setLang(code) {
  if (!dict[code]) return
  current = code
  try {
    localStorage.setItem(STORAGE_KEY, code)
  } catch (_) {
    /* 写不进去就只在本次会话生效 */
  }
  document.documentElement.lang = code
}

/** 下一个语言，供切换按钮循环使用。 */
export function nextLang() {
  const i = LANGS.findIndex((l) => l.code === current)
  return LANGS[(i + 1) % LANGS.length].code
}

/**
 * 取词条。缺词时回退到中文，再退到 key 本身 ——
 * 宁可显示一个眼熟的 key，也不要显示空白让人以为坏了。
 *
 * 计数词条可以另给一条 `<key>.one`，当 vars.n 为 1 时优先用它。
 * 中文不分单复数所以用不上，但英文的「1 keys」很扎眼，这条是为它准备的。
 *
 * @param {object} [vars] 插值参数，词条里写 {name}
 */
export function t(key, vars) {
  const table = dict[current]
  const one = vars && vars.n === 1 ? key + '.one' : null
  const s =
    (one && (table[one] ?? dict['zh-CN'][one])) ??
    table[key] ??
    dict['zh-CN'][key] ??
    key
  if (!vars) return s
  return s.replace(/\{(\w+)\}/g, (m, name) =>
    vars[name] === undefined ? m : String(vars[name]),
  )
}
