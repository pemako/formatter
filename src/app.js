/**
 * 应用层：事件绑定、状态栏、行号、分栏拖动、主题与本地持久化。
 *
 * JSON 与 YAML 共用 parser.js 的节点树，所以「输入格式」与「输出格式」
 * 是两个独立的选择，任意组合都能工作 —— 互相转换就是这么来的。
 *
 * 两个模式共用同一套输出面板与 TreeView：
 *   format  格式化 / 校验单份内容
 *   diff    对比两份内容，渲染 diff.js 产出的合并树
 */
import { parse, JsonError } from './lib/parser.js'
import { serialize, stats } from './lib/formatter.js'
import { TreeView } from './lib/tree.js'
import { diff, unified, sideBySide, diffOnlyRows } from './lib/diff.js'
import * as Yaml from './lib/yaml.js'
import { t, getLang, setLang, nextLang, LANGS } from './lib/i18n.js'
import './styles.css'

const $ = (id) => document.getElementById(id)

const dom = {
  workspace: document.querySelector('.workspace'),
  paneSwitch: $('pane-switch'),
  langToggle: $('lang-toggle'),
  input: $('input'),
  gutter: $('gutter'),
  gutterRows: $('gutter-rows'),
  editor: $('editor'),
  dropHint: $('drop-hint'),
  output: $('output'),
  viewTree: $('view-tree'),
  viewText: $('view-text'),
  outputCode: $('output-code'),
  textSizer: $('text-sizer'),
  statusbar: $('statusbar'),
  statusBadge: $('status-badge'),
  statusMsg: $('status-message'),
  statusJump: $('status-jump'),
  inputStats: $('input-stats'),
  outputStats: $('output-stats'),
  indent: $('indent-select'),
  sortKeys: $('sort-keys'),
  inputFormat: $('input-format'),
  search: $('tree-search'),
  searchCount: $('search-count'),
  fileInput: $('file-input'),
  toast: $('toast'),
  placeholder: $('placeholder'),
  // 对比模式
  modeSwitch: $('mode-switch'),
  inputA: $('input-a'),
  inputB: $('input-b'),
  diffFormat: $('diff-format'),
  diffStats: $('diff-stats'),
  diffPos: $('diff-pos'),
  diffOnly: $('diff-only'),
  diffSplit: $('diff-split'),
}

/* ══ 多语言 ═════════════════════════════════════════ */

/**
 * 把词条填进带 data-i18n* 标记的元素。
 *
 * 五种标记：
 *   data-i18n           元素文本
 *   data-i18n-title     title 属性（悬停提示）
 *   data-i18n-placeholder  输入框占位符
 *   data-i18n-aria      aria-label（读屏用，没有可见文本的控件）
 *   data-i18n-html      需要插标签的文案（比如带 <kbd> 的快捷键提示）
 */
function applyI18n() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n)
  })
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle)
  })
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder)
  })
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAria))
  })
  document.querySelectorAll('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml, {
      key: '<kbd>Ctrl</kbd>+<kbd>Enter</kbd>',
    })
  })

  document.documentElement.lang = getLang()
  syncThemeIcon() // 主题按钮的 title 跟着语言变
  syncLangLabel()
}

/** 语言按钮上显示的是「下一个」语言，点了就切到它。 */
function syncLangLabel() {
  const next = LANGS.find((l) => l.code === nextLang())
  dom.langToggle.textContent = next.label
  dom.langToggle.title = t('top.lang.title')
}

/**
 * 切换语言。除了静态文本，还要把已经显示在屏幕上的动态内容重画一遍 ——
 * 状态栏、统计、搜索计数都是运行时拼出来的，不重画就会中英混杂。
 *
 * 树形视图里的「N 个键」「显示更多」也走词条，而它们是渲染时就写进 DOM 的，
 * 所以必须重建整棵树，光换静态文本不够。
 */
function switchLang() {
  setLang(nextLang())
  applyI18n()

  updateInputStats()
  updateOutputStats()
  updateSearchLabel()

  // 树是渲染时把译文写死进 DOM 的，换语言必须重建
  if (state.mode === 'diff') {
    updateDiffStats()
    if (lastDiff) {
      tree.render(lastDiff.tree)
      tree.setDiffPaths(lastDiff.diffPaths)
      tree.setDiffOnly(dom.diffOnly.checked)
      rendered.tree = lastDiff.tree
      if (state.view === 'text') paintDiffText()
      diffCursor = -1
      dom.diffPos.textContent = ''
      const s = lastDiff.summary
      if (s.total === 0) {
        setStatus('ok', t('badge.same'), t('diff.identical'))
      } else if (s.total === s.format) {
        setStatus(
          'ok',
          t('badge.same'),
          t('diff.identicalFormat', { n: s.format }),
        )
      } else {
        setStatus(
          'warn',
          t('badge.diff'),
          [t('diff.count', { n: s.total }), diffSummaryText(s)].join(' · '),
        )
      }
    } else {
      setStatus('idle', t('badge.idle'), t('diff.needBoth'))
    }
    return
  }

  if (state.node && state.view === 'tree') {
    tree.render(state.node)
    rendered.tree = state.node
    runSearch()
  }

  // 状态栏：重跑一次当前状态对应的文案。没内容时回到「就绪」
  if (!dom.input.value.trim()) {
    setStatus('idle', t('badge.idle'), t('status.waiting'))
  } else if (state.node) {
    reportSuccess([], 'format')
  }
}

const STORAGE_KEY = 'json-formatter-prefs'

const state = {
  mode: 'format', // 'format' | 'diff'
  view: 'tree', // 'tree' | 'text'
  outFormat: 'json', // 'json' | 'yaml'，输出用哪种格式
  inFormat: 'json', // 最近一次实际用于解析的格式（自动识别的结果）
  node: null, // 最近一次成功解析的节点树
  formatted: '', // 与 node 对应的文本输出，供复制/下载
  errorLine: 0, // 出错行，用于行号高亮；0 表示无错
  errorIndex: -1,
  errorEl: null, // 出错发生在哪个输入框，供「跳转到出错位置」用
}

const tree = new TreeView(dom.viewTree, {
  onCopyPath: (path) => copyText(path, t('toast.copiedPath', { path })),
})

/**
 * 两个视图各自「上次画了什么」，用来避免重复渲染，也避免留下过期内容。
 * text 存的是渲染时的参数指纹，tree 存的是节点本身（树形与输出格式无关）。
 */
const rendered = { text: null, tree: null }

/** 文本视图的渲染指纹：格式、缩进、排序任一改变都要重画。 */
const renderKey = () =>
  `${state.outFormat}|${dom.indent.value}|${dom.sortKeys.checked}`

/**
 * 作废文本视图的缓存。
 * 只动 text：树形视图画的是节点树，与输出格式、缩进、排序都无关，
 * 跟着一起重建纯属浪费（大文件下这一下就是明显的卡顿）。
 */
function invalidate() {
  rendered.text = null
}

/* ══ 格式识别与分派 ═════════════════════════════════ */

/**
 * 猜输入是 JSON 还是 YAML，顺带把解析结果带出来。
 *
 * JSON 是 YAML 的子集，判断方式是「先按 JSON 试，不行再交给 YAML」。
 * 关键是把成功的结果一起返回 —— 否则调用方还要再解析一遍，
 * 2 MB 的输入就是白扔 30 多毫秒，越大越亏。
 *
 * @returns {{format: string, result: object|null}} result 为 null 表示还没解析
 */
function detectFormat(text) {
  const trimmed = text.trim()
  if (!trimmed) return { format: 'json', result: null }

  const first = trimmed[0]
  if (first !== '{' && first !== '[') return { format: 'yaml', result: null }

  // { [ 开头也可能是 YAML 的流式集合外加注释、文档标记等
  if (/^\s*(?:---|%YAML|#)/m.test(text)) return { format: 'yaml', result: null }

  try {
    return { format: 'json', result: parse(text, { lenient: false }) }
  } catch (_) {
    return { format: 'yaml', result: null }
  }
}

/**
 * 定下输入格式；能顺便拿到解析结果就一起带回来。
 * @param {string} [chosen] 格式选择器的值，默认取格式化模式那个
 * @returns {{format: string, result: object|null}}
 */
function resolveInFormat(text, chosen) {
  const pick = chosen === undefined ? dom.inputFormat.value : chosen
  return pick === 'auto' ? detectFormat(text) : { format: pick, result: null }
}

/** 按输出格式序列化节点树。 */
function emit(node, opts) {
  const options = opts || {}
  if (state.outFormat === 'yaml') {
    return Yaml.serialize(node, {
      // YAML 用空格数；Tab 不能作 YAML 缩进，退回 2 空格
      indent: dom.indent.value === 'tab' ? 2 : Number(dom.indent.value),
      sortKeys: dom.sortKeys.checked,
      html: options.html,
      flow: options.compact,
    })
  }
  return serialize(node, {
    indent: options.compact ? '' : currentIndent(),
    sortKeys: dom.sortKeys.checked,
    html: options.html,
  })
}

const formatLabel = (f) => (f === 'yaml' ? 'YAML' : 'JSON')
const fileExt = () => (state.outFormat === 'yaml' ? 'yaml' : 'json')

/* ══ 文本视图：虚拟滚动 ═════════════════════════════ */

/*
 * 只把视口内的行放进 DOM，所以任意大小的输出都能带语法高亮 ——
 * 不再需要「超过 N 就关掉颜色」那种降级。
 *
 * 高亮的代价全在 DOM：每个 token 一层 <span>，每 MB 文本约 14 万个元素，
 * 浏览器要为每个都算布局。以前的做法是整份塞进 innerHTML，于是只能划一条
 * 512 KB 的线（实测 1 MB 在 Firefox 上就滑不动了）。现在 DOM 里永远只有
 * 几十行，代价与文件大小无关。
 *
 * 能这么切分的前提：换行符只出现在 <span> 之外，每行的标记自闭合。
 * 这一点由 tests/parser.test.js 与 tests/yaml.test.js 里的用例锁住。
 */

/*
 * 视口上下各多渲染多少行。
 *
 * 这个值直接决定滚动手感：太小就得频繁重建 DOM，滚快一点就跟不上，
 * 表现为一格一格地顿。实测 8 行明显不够（一屏才 40 行左右），
 * 给到两屏的量，滚动时绝大多数位移都落在已渲染的范围里，不用重画。
 */
const TEXT_OVERSCAN = 80

/**
 * 当前输出的所有行；纯文本与高亮各存一份，避免滚动时重复序列化。
 *
 * sep 是拼接可见行时用的分隔符。格式化模式下每行的高亮标记自闭合、行与行
 * 之间靠换行分隔，所以用换行；对比模式要给整行上色，每行外面包了一层块级
 * 元素，块之间再插换行就会多出空行，所以用空串。
 */
const textLines = { plain: [], html: [], sep: '\n' }
let textFirst = -1 // 已渲染区间的首行，避免重复绘制
let textLineHeight = 0

/** 量一次行高，跟着 CSS 走。 */
function textRowHeight() {
  if (!textLineHeight) {
    const h = parseFloat(getComputedStyle(dom.outputCode).lineHeight)
    textLineHeight = Number.isFinite(h) && h > 0 ? h : 20
  }
  return textLineHeight
}

/**
 * 把输出交给文本视图。只切分与记账，不立即渲染整份内容。
 * @param {string} plain 已算好的纯文本，避免重复序列化
 */
function paintText(node, plain, opts) {
  const options = opts || {}
  const html = emit(node, { compact: options.compact, html: true })

  // 常规文本视图走虚拟滚动，不能带着对比模式的自然流样式
  dom.outputCode.classList.remove('is-split')
  textLines.plain = plain.split('\n')
  textLines.html = html.split('\n')
  textLines.sep = '\n'

  // 行数对不上说明高亮与纯文本的换行处理不一致，那样滚动会错位。
  // 宁可退回整份渲染，也不要显示错位的内容。
  if (textLines.html.length !== textLines.plain.length) {
    dom.textSizer.style.height = ''
    dom.outputCode.style.transform = ''
    dom.outputCode.innerHTML = html
    textFirst = -1
    return true
  }

  // 加 20px 对应 code 的上下 padding，否则滚到底会差一截
  dom.textSizer.style.height = `${textLines.plain.length * textRowHeight() + 20}px`
  textFirst = -1
  paintTextRows(true)
  return true
}

/** 渲染当前视口对应的那几十行。 */
function paintTextRows(force) {
  const total = textLines.html.length
  if (!total) return

  const lh = textRowHeight()
  const viewLines = Math.ceil(dom.output.clientHeight / lh)
  const visible = viewLines + TEXT_OVERSCAN * 2
  const firstVisible = Math.floor(dom.output.scrollTop / lh)
  const want = Math.max(0, firstVisible - TEXT_OVERSCAN)

  /*
   * 跳过重建的条件是「已渲染的区间确实盖住了视口」，而不是「want 离
   * textFirst 不远」。
   *
   * 曾经用的是后者（|want - textFirst| < 40）。它错在 want 被
   * max(0, …) 夹住了：靠近顶部时 want 恒为 0，不再反映视口实际移动了
   * 多少。于是快速上滑时可能停在 textFirst=20 却判定「够近」跳过重建，
   * 而 transform 仍平移了 20 行 —— 顶部就空出 20 行。
   * 复现序列（首行依次为）：0 → 280 → 100 → 0。
   *
   * 按覆盖判断顺带更省：只有滚出 overscan 缓冲才重建，比原来每 40 行
   * 一次更少，手感不受影响。
   */
  const needEnd = Math.min(total, firstVisible + viewLines)
  const covers =
    textFirst >= 0 &&
    textFirst <= firstVisible &&
    textFirst + visible >= needEnd

  if (!force && covers) return

  textFirst = want
  const last = Math.min(total, want + visible)
  dom.outputCode.innerHTML = textLines.html
    .slice(want, last)
    .join(textLines.sep)
  dom.outputCode.style.transform = `translateY(${want * lh}px)`
}

/** 清掉文本视图的内容与记账。 */
function clearText() {
  textLines.plain = []
  textLines.html = []
  textLines.sep = '\n'
  textFirst = -1
  diffSplitShown = 0
  // 分栏的样式类也必须一并清掉，否则格式化模式的虚拟滚动会被它破坏
  dom.outputCode.classList.remove('is-split')
  dom.outputCode.textContent = ''
  dom.outputCode.style.transform = ''
  dom.textSizer.style.height = ''
}

/**
 * 记下 / 还原状态栏。
 * withBusy 会把它改成「处理中」，纯展示性的操作（展开、折叠、切视图）
 * 算完后要还原成原来的结果说明，而不是停在「处理中」。
 */
const snapshotStatus = () => ({
  kind: dom.statusbar.dataset.state,
  badge: dom.statusBadge.textContent,
  msg: dom.statusMsg.textContent,
})

const restoreStatus = (s) => setStatus(s.kind, s.badge, s.msg)

/* ══ 忙碌指示 ═══════════════════════════════════════ */

/**
 * 大文件的解析与渲染是同步的，会占住主线程。光设置一个「处理中」的样式没用 ——
 * 浏览器要等当前任务让出后才会重绘，用户看到的仍然是一动不动的旧画面。
 * 所以这里必须先让出一帧，等指示器真的画出来了再干活。
 */
const BUSY_THRESHOLD = 1024 * 1024 // 超过 1 MB 才值得显示，小文件一闪而过更烦

function setBusy(on) {
  document.body.classList.toggle('is-busy', on)
}

/**
 * 让出一帧，给浏览器机会把忙碌状态画出来。
 * 两次 rAF 才保险：第一次回调时样式改动还没提交，第二次才确保已经绘制。
 * 没有 rAF 的环境（老浏览器、测试宿主）退回 setTimeout。
 */
const raf = window.requestAnimationFrame
  ? (fn) => window.requestAnimationFrame(fn)
  : (fn) => setTimeout(fn, 16)

const nextFrame = () => new Promise((resolve) => raf(() => raf(resolve)))

/**
 * 包一层忙碌指示：内容够大就先显示指示器、让出一帧，再执行 job。
 * @param {Function} job 同步任务
 * @param {string} label 状态栏上显示的说明
 * @param {object} [opts] force: 不看输入大小，一律显示指示器 ——
 *   「全部展开」的代价取决于树有多少节点，跟输入文本长度不成比例
 */
async function withBusy(job, label, opts) {
  const force = opts && opts.force
  if (!force && dom.input.value.length < BUSY_THRESHOLD) {
    job()
    return
  }

  setBusy(true)
  setStatus('busy', t('badge.busy'), label)
  await nextFrame()
  try {
    job()
  } finally {
    setBusy(false)
  }
}

/* ══ 偏好持久化 ═════════════════════════════════════ */

/**
 * 上次用的模式与视图。不在 loadPrefs 里直接切 —— switchMode 会触发解析与渲染，
 * 那时候分栏比例、行号这些还没初始化完；而且先切换会触发 savePrefs，把还没
 * 恢复的偏好覆盖掉。留到启动流程末尾，等所有偏好都就位后再应用。
 */
let savedMode = null
let savedView = null

function loadPrefs() {
  let prefs = {}
  try {
    prefs = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
  } catch (_) {
    /* 存储损坏就用默认值 */
  }

  if (prefs.indent) dom.indent.value = prefs.indent
  if (prefs.sortKeys) dom.sortKeys.checked = true
  if (prefs.inputFormat) dom.inputFormat.value = prefs.inputFormat
  if (prefs.outFormat === 'yaml') setOutFormat('yaml', { silent: true })
  if (prefs.theme) document.documentElement.dataset.theme = prefs.theme
  else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
    document.documentElement.dataset.theme = 'dark'
  }
  if (prefs.view === 'text' || prefs.view === 'tree') savedView = prefs.view
  if (typeof prefs.paneRatio === 'number') state.paneRatio = prefs.paneRatio
  if (typeof prefs.splitRatio === 'number') state.splitRatio = prefs.splitRatio
  if (prefs.diffFormat) dom.diffFormat.value = prefs.diffFormat
  if (prefs.diffSplit) dom.diffSplit.checked = true
  if (prefs.mode === 'diff') savedMode = 'diff'
  syncThemeIcon()
}

function savePrefs() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        indent: dom.indent.value,
        sortKeys: dom.sortKeys.checked,
        inputFormat: dom.inputFormat.value,
        outFormat: state.outFormat,
        theme: document.documentElement.dataset.theme,
        view: state.view,
        paneRatio: state.paneRatio,
        splitRatio: state.splitRatio,
        mode: state.mode,
        diffFormat: dom.diffFormat.value,
        diffSplit: dom.diffSplit.checked,
      }),
    )
  } catch (_) {
    /* 隐私模式下写不进去，忽略 */
  }
}

/* ══ 状态栏与提示 ═══════════════════════════════════ */

function setStatus(kind, badge, message, jumpIndex) {
  dom.statusbar.dataset.state = kind
  dom.statusBadge.textContent = badge
  dom.statusMsg.textContent = message
  dom.statusMsg.title = message

  const canJump = typeof jumpIndex === 'number' && jumpIndex >= 0
  dom.statusJump.hidden = !canJump
  state.errorIndex = canJump ? jumpIndex : -1
}

let toastTimer = 0
function toast(message) {
  dom.toast.textContent = message
  dom.toast.classList.add('is-visible')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => dom.toast.classList.remove('is-visible'), 1800)
}

const formatBytes = (n) =>
  n < 1024
    ? `${n} B`
    : n < 1024 * 1024
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1024 / 1024).toFixed(2)} MB`

const byteLength = (str) => new TextEncoder().encode(str).length

function updateInputStats() {
  const text = dom.input.value
  if (!text) {
    dom.inputStats.textContent = ''
    return
  }
  const lines = text.split('\n').length
  dom.inputStats.textContent = t('stats.input', {
    lines,
    chars: text.length,
    size: formatBytes(byteLength(text)),
  })
}

function updateOutputStats() {
  if (!state.node) {
    dom.outputStats.textContent = ''
    return
  }
  const s = stats(state.node)
  const size = byteLength(state.formatted)
  dom.outputStats.textContent = t('stats.output', {
    size: formatBytes(size),
    depth: s.depth,
    objects: s.objects,
    arrays: s.arrays,
    keys: s.keys,
    strings: s.strings,
    numbers: s.numbers,
    booleans: s.booleans,
    nulls: s.nulls,
  })
}

/* ══ 行号 ═══════════════════════════════════════════ */

/**
 * 行号槽只渲染视口内的那些行，代价与文件大小无关。
 *
 * 全量渲染是不可行的：20 MB 输入有 100 万行，每行一个 <b> 塞进 innerHTML
 * 要 3.6 秒，而且输入、格式化、切格式每次都要重来一遍。
 *
 * 实现：行号槽自身不滚动，只把可见区间那几十个 <b> 用 transform 平移到位，
 * 平移量里减掉 textarea 的 scrollTop，视觉上就跟着一起滚。
 */
const GUTTER_OVERSCAN = 10 // 视口上下各多画几行，滚动时不露白

let gutterLines = -1
let gutterKey = '' // 已渲染区间的指纹（首行-末行-出错行），避免重复绘制
let gutterLineHeight = 0

/** 量一次行高（跟着 CSS 走，不硬编码）。只在首次与窗口尺寸变化时重新测。 */
function lineHeight() {
  if (!gutterLineHeight) {
    const h = parseFloat(getComputedStyle(dom.input).lineHeight)
    gutterLineHeight = Number.isFinite(h) && h > 0 ? h : 20
  }
  return gutterLineHeight
}

/**
 * textarea 的可视高度。
 *
 * clientHeight 会触发同步布局，大文件下代价极高（20 MB 时首次读要 3 秒），
 * 所以缓存起来 —— 它只受窗口尺寸与分栏位置影响，跟内容多少无关。
 *
 * 但缓存不能认 0：脚本在 DOMContentLoaded 前跑时布局还没完成，
 * clientHeight 是 0，那时缓存下来就会一直只画一行。所以拿到 0 就不缓存，
 * 下次再问，并给一个够用的兜底值撑过首帧。
 */
let gutterViewport = 0
function viewportHeight() {
  if (gutterViewport) return gutterViewport
  const h = dom.input.clientHeight
  if (h > 0) gutterViewport = h
  return h || 600
}

/**
 * @param {boolean} [force] 行数没变也强制重画（出错行变化时要用）
 */
function renderGutter(force) {
  const count = dom.input.value.split('\n').length
  const changed = count !== gutterLines
  gutterLines = count

  if (changed || force) {
    gutterKey = '' // 区间作废，下面必然重画
    // 宽度跟着最大行号的位数走。用 ch 单位（等宽字体下就是一个数字的宽度）
    // 比按 8px 估算准：字号变了、用户改了系统字体都不会算错。
    // 8px/字符 + 24px 内边距在 5 位数时会多出十几像素的空白。
    dom.gutter.style.width = `calc(${String(count).length}ch + 14px)`
  }

  // 内容刚变时读 scrollTop 会强制浏览器完成整个 textarea 的排版 ——
  // 20 MB 要 3 秒多，而且是同步阻塞的，用户看到的就是「卡死」。
  // 所以这一趟先按 scrollTop = 0 画（内容换新，视图本来也回到顶部），
  // 真正的位置留到下一帧校正，那时排版已经算完，读取是免费的。
  if (changed) {
    paintGutter(0)
    raf(() => paintGutter())
    return
  }
  paintGutter()
}

/**
 * 把可见区间的行号画出来。
 * @param {number} [scrollTop] 指定滚动位置；省略则读实际值（可能触发布局）
 */
function paintGutter(scrollTop) {
  const lh = lineHeight()
  const top = scrollTop === undefined ? dom.input.scrollTop : scrollTop
  const visible = Math.ceil(viewportHeight() / lh) + GUTTER_OVERSCAN * 2

  const first = Math.max(1, Math.floor(top / lh) - GUTTER_OVERSCAN + 1)
  const last = Math.min(gutterLines, first + visible)

  // 区间没变就只需要更新平移量，不必重建元素。
  // 指纹要带上 last：首帧读到的 clientHeight 可能偏小（布局未完成），
  // 下一帧校正时首行往往还是同一个，只看 first 会误判成「不用重画」。
  const key = `${first}-${last}-${state.errorLine}`
  if (key !== gutterKey) {
    gutterKey = key
    let html = ''
    for (let i = first; i <= last; i++) {
      html +=
        i === state.errorLine ? `<b class="is-error">${i}</b>` : `<b>${i}</b>`
    }
    dom.gutterRows.innerHTML = html
  }
  // 首行的文档坐标减去已滚动的距离 = 它该出现在槽内的位置
  dom.gutterRows.style.transform = `translateY(${(first - 1) * lh - top}px)`
}

// 注意要包一层：直接传 paintGutter 会把 Event 对象当成 scrollTop 参数，
// 算出的行号区间是 NaN，行号会整片消失。
dom.input.addEventListener('scroll', () => paintGutter())

/*
 * 文本视图滚动时重画可见行；树形视图不需要（它自己懒渲染）。
 *
 * 用 rAF 节流：一次滚动手势会连发几十个 scroll 事件，每个都同步算一遍
 * 太浪费，而且 clientHeight/scrollTop 都是强制布局的读操作。
 * 合并到一帧里做一次，滚动才跟手。
 */
let textScrollPending = false
dom.output.addEventListener(
  'scroll',
  () => {
    // 分栏走自然文档流，没有虚拟窗口要重绘
    if (state.view !== 'text' || textScrollPending) return
    if (dom.outputCode.classList.contains('is-split')) return
    textScrollPending = true
    raf(() => {
      textScrollPending = false
      paintTextRows()
    })
  },
  { passive: true },
)

// 视口高度变了，可见行数也变；行高也可能因字体加载而改变
window.addEventListener('resize', () => {
  gutterViewport = 0
  gutterLineHeight = 0
  gutterKey = ''
  paintGutter()

  textLineHeight = 0
  textFirst = -1
  if (state.view === 'text') paintTextRows(true)
})

/* ══ 核心动作 ═══════════════════════════════════════ */

function currentIndent() {
  const v = dom.indent.value
  return v === 'tab' ? '\t' : ' '.repeat(Number(v))
}

/**
 * 解析输入。成功返回 {value, warnings}，失败返回 null 并更新状态栏。
 * @param {boolean} lenient 是否启用容错解析（仅 JSON 有效，YAML 本身就宽松）
 */
function parseInput(lenient) {
  const text = dom.input.value

  if (!text.trim()) {
    state.node = null
    state.formatted = ''
    state.errorLine = 0
    dom.editor.classList.remove('has-error')
    dom.output.classList.remove('has-content')
    dom.viewTree.textContent = ''
    clearText()
    updateOutputStats()
    renderGutter()
    setStatus('idle', t('badge.idle'), t('status.waiting'))
    return null
  }

  // 行号槽要跟当前内容对齐。走 input 事件时它已经画过了，但内容也可能是
  // 粘贴、拖放或程序设进来的 —— 那些路径没经过 input 事件。
  // renderGutter 自己会判断行数有没有变，重复调用不会多花时间。
  renderGutter()

  const detected = resolveInFormat(text)
  const inFormat = detected.format
  state.inFormat = inFormat

  // 自动识别时已经按 JSON 解析成功了，直接用那份结果，不再解析第二遍。
  // lenient 模式要重新解析，因为识别用的是严格模式。
  if (detected.result && !lenient) {
    state.errorLine = 0
    dom.editor.classList.remove('has-error')
    return detected.result
  }

  try {
    const result =
      inFormat === 'yaml' ? Yaml.parse(text) : parse(text, { lenient })
    state.errorLine = 0
    dom.editor.classList.remove('has-error')
    return result
  } catch (err) {
    if (!(err instanceof JsonError)) throw err

    state.node = null
    state.errorLine = err.line
    state.errorEl = dom.input
    dom.editor.classList.add('has-error')
    renderGutter()
    setStatus(
      'error',
      t('badge.invalid'),
      t('status.error', {
        format: formatLabel(inFormat),
        line: err.line,
        column: err.column,
        message: err.message,
      }),
      err.index,
    )
    return null
  }
}

/** 用当前设置重新渲染输出（不重新解析）。 */
function renderOutput() {
  if (!state.node) return

  state.formatted = emit(state.node)
  dom.output.classList.add('has-content')

  if (state.view === 'text') {
    paintText(state.node, state.formatted)
    rendered.text = renderKey()
  } else if (rendered.tree !== state.node) {
    // 节点没换过就不必重建树；切输出格式、改缩进都不影响树形结构
    tree.render(state.node)
    rendered.tree = state.node
    runSearch()
  }
  updateOutputStats()
}

function reportSuccess(warnings, verb) {
  const from = formatLabel(state.inFormat)
  const to = formatLabel(state.outFormat)
  const conv = state.inFormat === state.outFormat ? from : `${from} → ${to}`

  if (warnings && warnings.length) {
    const first = warnings[0]
    const more =
      warnings.length > 1 ? t('status.warnMore', { n: warnings.length }) : ''
    setStatus(
      'warn',
      t('badge.warn'),
      t('status.warnFirst', { line: first.line, message: first.message, more }),
      first.index,
    )
  } else {
    setStatus(
      'ok',
      t('badge.valid'),
      t('status.ok', { verb: t(`verb.${verb}`), conv }),
    )
  }
}

/** 窄屏下（面板切换条可见时）为真。 */
const isNarrow = () => dom.paneSwitch.offsetParent !== null

function doFormat() {
  return withBusy(() => {
    const result = parseInput(false)
    if (!result) return
    state.node = result.value
    renderOutput()
    reportSuccess(result.warnings, 'format')
    // 手机上点完格式化要能看到结果，否则还停在输入面板上
    if (isNarrow()) switchPane('output')
  }, t('busy.parse'))
}

function doMinify() {
  return withBusy(() => {
    const result = parseInput(false)
    if (!result) return
    state.node = result.value

    const minified = emit(state.node, { compact: true })
    state.formatted = minified

    dom.output.classList.add('has-content')
    switchView('text')
    paintText(state.node, minified, { compact: true })
    // 压缩输出不是常规排版，指纹留空，切走再切回会按当前设置重排。
    // 树形不受影响，所以不动 rendered.tree。
    rendered.text = null
    updateOutputStats()

    const before = byteLength(dom.input.value)
    const after = byteLength(minified)
    const saved =
      before > 0 ? Math.max(0, Math.round((1 - after / before) * 100)) : 0
    setStatus(
      'ok',
      t('badge.minified'),
      t('status.minified', {
        before: formatBytes(before),
        after: formatBytes(after),
        percent: saved,
      }),
    )
    if (isNarrow()) switchPane('output')
  }, t('busy.minify'))
}

function doValidate() {
  return withBusy(() => {
    const result = parseInput(false)
    if (!result) return
    state.node = result.value
    renderOutput()

    if (result.warnings.length) {
      reportSuccess(result.warnings, 'validate')
    } else {
      const s = stats(state.node)
      setStatus(
        'ok',
        t('badge.valid'),
        t('status.validOk', {
          format: formatLabel(state.inFormat),
          depth: s.depth,
          objects: s.objects,
          arrays: s.arrays,
          keys: s.keys,
        }),
      )
    }
  }, t('busy.validate'))
}

/**
 * 容错解析并把结果写回输入框。
 * JSON 走 lenient 模式修常见手写问题；YAML 本身容错性就强，
 * 这里等于「规范化重排」：统一缩进、引号策略、去掉注释。
 */
function doRepair() {
  const before = dom.input.value
  if (!before.trim()) {
    toast(t('toast.nothingToRepair'))
    return
  }

  const inFormat = resolveInFormat(before).format
  state.inFormat = inFormat

  let result
  try {
    result =
      inFormat === 'yaml'
        ? Yaml.parse(before)
        : parse(before, { lenient: true })
  } catch (err) {
    if (!(err instanceof JsonError)) throw err
    state.errorLine = err.line
    dom.editor.classList.add('has-error')
    renderGutter()
    setStatus(
      'error',
      t('badge.cantRepair'),
      t('status.error', {
        format: formatLabel(inFormat),
        line: err.line,
        column: err.column,
        message: err.message,
      }),
      err.index,
    )
    return
  }

  state.node = result.value
  // 写回输入框要用「输入格式」，否则会把输入框的内容换成另一种语言
  const outFormat = state.outFormat
  state.outFormat = inFormat
  dom.input.value = emit(state.node)
  state.outFormat = outFormat

  state.errorLine = 0
  dom.editor.classList.remove('has-error')
  renderGutter(true)
  updateInputStats()
  renderOutput()

  if (result.warnings.length) {
    setStatus(
      'ok',
      t('badge.repaired'),
      t('status.repaired', {
        n: result.warnings.length,
        detail: result.warnings
          .map((w) => w.message)
          .slice(0, 3)
          .join('；'),
      }),
    )
    toast(t('toast.repairedN', { n: result.warnings.length }))
  } else {
    setStatus('ok', t('badge.valid'), t('status.noRepairNeeded'))
    toast(
      inFormat === 'yaml' ? t('toast.reformatted') : t('toast.noRepairNeeded'),
    )
  }
}

/* ══ 对比模式 ═══════════════════════════════════════ */

/** 最近一次对比的结果，跳转与「只看差异」都要用。 */
let lastDiff = null

/**
 * 解析对比模式的一侧。失败时把错误报到状态栏并返回 null。
 * @param {HTMLTextAreaElement} el 出错时要能跳回这个框
 * @param {string} errKey 'diff.errorA' | 'diff.errorB'
 */
function parseSide(el, errKey) {
  const text = el.value
  const detected = resolveInFormat(text, dom.diffFormat.value)
  if (detected.result) return detected.result

  try {
    return detected.format === 'yaml' ? Yaml.parse(text) : parse(text)
  } catch (err) {
    if (!(err instanceof JsonError)) throw err
    state.errorIndex = err.index
    state.errorEl = el
    setStatus(
      'error',
      t('badge.invalid'),
      t(errKey, {
        msg: t('status.error', {
          format: formatLabel(detected.format),
          line: err.line,
          column: err.column,
          message: err.message,
        }),
      }),
      err.index,
    )
    return null
  }
}

/** 清空对比结果与相关界面状态。 */
function clearDiff() {
  lastDiff = null
  diffCursor = -1
  diffTextJumps = []
  tree.clearDiffNav()
  clearText()
  dom.viewTree.textContent = ''
  dom.output.classList.remove('has-content')
  dom.diffPos.textContent = ''
  rendered.tree = null
  updateDiffStats()
}

function updateDiffStats() {
  const a = dom.inputA.value
  const b = dom.inputB.value
  if (!a && !b) {
    dom.diffStats.textContent = ''
    return
  }
  const line = (s) => (s ? s.split('\n').length : 0)
  dom.diffStats.textContent = `A ${line(a)} · B ${line(b)} · ${formatBytes(
    byteLength(a) + byteLength(b),
  )}`
}

/** 把汇总拼成状态栏那一行。 */
function diffSummaryText(summary) {
  const base = t('diff.summary', {
    added: summary.added,
    removed: summary.removed,
    changed: summary.changed,
  })
  return summary.format
    ? t('diff.summaryFormat', { base, format: summary.format })
    : base
}

/**
 * 跑一次对比。
 *
 * diff 本身很便宜（2 MB 两侧全比也就 65 ms），花时间的仍然是渲染 ——
 * 所以合并树交给 TreeView 后由它只展开有差异的路径，而不是全铺开。
 */
function doDiff() {
  const rawA = dom.inputA.value
  const rawB = dom.inputB.value

  if (!rawA.trim() || !rawB.trim()) {
    clearDiff()
    setStatus('idle', t('badge.idle'), t('diff.needBoth'))
    return
  }

  return withBusy(() => {
    state.errorIndex = -1
    state.errorEl = null

    const ra = parseSide(dom.inputA, 'diff.errorA')
    if (!ra) return
    const rb = parseSide(dom.inputB, 'diff.errorB')
    if (!rb) return

    const result = diff(ra.value, rb.value)
    lastDiff = result
    diffCursor = -1

    // 合并树也是合法的节点树，所以直接交给同一个 TreeView
    tree.render(result.tree)
    tree.setDiffPaths(result.diffPaths)
    tree.setDiffOnly(dom.diffOnly.checked)
    rendered.tree = result.tree
    dom.output.classList.add('has-content')
    dom.diffPos.textContent = ''
    updateDiffStats()

    // 停在文本视图时把文本也画出来，否则要手动切一下才出内容
    if (state.view === 'text') paintDiffText()
    else clearText()

    const s = result.summary
    if (s.total === 0) {
      setStatus('ok', t('badge.same'), t('diff.identical'))
    } else if (s.total === s.format) {
      // 只有写法不同：数据其实一样，得说清楚，否则用户会以为真变了
      setStatus(
        'ok',
        t('badge.same'),
        t('diff.identicalFormat', { n: s.format }),
      )
    } else {
      const parts = [t('diff.count', { n: s.total }), diffSummaryText(s)]
      // 超大数组降级成按位置比对时如实告知，别让人以为是完整比对
      if (result.degraded.length) {
        parts.push(t('diff.degraded', { n: result.degraded.length }))
      }
      setStatus('warn', t('badge.diff'), parts.join(' · '))
    }

    if (isNarrow()) switchPane('output')
  }, t('busy.parse'))
}

/** 折叠占位符。 */
const DIFF_FOLD = '\u22ef' // ⋯

/** 文本视图里每处差异的行号（受「只看差异」过滤影响）。 */
let diffTextJumps = []

/** 分栏实际渲染出来的行数（超过上限会被截断，跳转时要据此判断目标是否可见）。 */
let diffSplitShown = 0

/**
 * 把统一 diff 文本交给文本视图。
 *
 * 复用格式化模式那套虚拟滚动：DOM 里永远只有视口内的几十行，所以再大的
 * diff 也不卡。区别只有两点 —— 每行外面包了块级元素好整行上色，因此拼接
 * 时不能再插换行（见 textLines.sep）。
 */
/**
 * 分栏时一次渲染多少行的上限。
 *
 * 分栏放弃了虚拟滚动（见 paintDiffSplit 的说明），所以行数要有个上限。
 * 实测每行 11 个元素，3000 行注入加布局约 70ms、6000 行约 140ms ——
 * 比整份语法高亮那种量级（每 MB 14 万个元素）轻得多。取 4000 行，
 * 超了就如实告知，用「只看差异」把范围收窄。
 */
const SPLIT_ROW_LIMIT = 4000

function paintDiffText() {
  if (!lastDiff) return

  // 两种呈现各缓存一份：来回切开关时不必重算
  const split = dom.diffSplit.checked
  const key = split ? 'split' : 'unified'
  if (!lastDiff[key]) {
    lastDiff[key] = split ? sideBySide(lastDiff.tree) : unified(lastDiff.tree)
  }
  const u = lastDiff[key]

  // 「只看差异」：只留差异行与上下若干行，中间折叠处插一个占位
  let plain = u.plain
  let html = u.html
  let jumps = u.jumps

  if (dom.diffOnly.checked) {
    const rows = diffOnlyRows(u.marks)
    // 折叠占位行用 -1 表示
    plain = rows.map((i) => (i < 0 ? DIFF_FOLD : u.plain[i]))
    html = rows.map((i) =>
      i < 0 ? `<span class="dl dl-fold">${DIFF_FOLD}</span>` : u.html[i],
    )
    // 跳转目标要换算到过滤后的坐标系
    const at = new Map()
    rows.forEach((src, out) => {
      if (src >= 0) at.set(src, out)
    })
    jumps = u.jumps.map((line) => (at.has(line) ? at.get(line) : -1))
  }

  diffTextJumps = jumps
  dom.outputCode.classList.toggle('is-split', split)

  if (split) {
    paintDiffSplit(plain, html)
    return
  }

  diffSplitShown = 0

  textLines.plain = plain
  textLines.html = html
  textLines.sep = '' // 每行已是块级元素，再插换行会多出空行

  dom.textSizer.style.height = `${plain.length * textRowHeight() + 20}px`
  textFirst = -1
  paintTextRows(true)
}

/**
 * 分栏渲染：一次全部铺出来，走自然文档流。
 *
 * 为什么这里不做虚拟滚动 —— 分栏最想解决的是「两列各占一半、不用横滑」，
 * 而要做到这点，超出列宽的长行就必须折行；一折行行高就不再一致，而虚拟滚动
 * 恰恰依赖行高一致来算位置。两者只能取一个。
 *
 * 取折行，是因为另一个选择是把长行裁掉 —— 那会把差异本身藏起来（长 URL 的
 * 区别往往就在中段）。代价是行数要设上限，见 SPLIT_ROW_LIMIT；分栏的行结构
 * 很简单，所以这个上限可以给得比较宽。
 */
function paintDiffSplit(plain, html) {
  // 自然流：清掉虚拟滚动那套记账，免得切回统一视图时读到过期状态
  textLines.plain = plain
  textLines.html = html
  textLines.sep = ''
  textFirst = -1
  dom.textSizer.style.height = ''
  dom.outputCode.style.transform = ''

  const over = html.length - SPLIT_ROW_LIMIT
  const shown = over > 0 ? html.slice(0, SPLIT_ROW_LIMIT) : html
  diffSplitShown = shown.length
  dom.outputCode.innerHTML = shown.join('')

  if (over > 0) {
    // 如实告知截断，而不是让人以为后面没内容了
    const note = document.createElement('span')
    note.className = 'dl dl-fold'
    note.textContent = t('diff.splitTruncated', { n: over })
    dom.outputCode.appendChild(note)
  }
}

/** 对比模式下可复制/下载的文本：统一 diff 的纯文本形式。 */
function diffPlainText() {
  if (!lastDiff) return ''
  // 导出的形态跟着当前呈现走：看的是分栏就导出分栏
  const split = dom.diffSplit.checked
  const key = split ? 'split' : 'unified'
  if (!lastDiff[key]) {
    lastDiff[key] = split ? sideBySide(lastDiff.tree) : unified(lastDiff.tree)
  }
  return lastDiff[key].plain.join('\n')
}

/**
 * 差异跳转。两个视图共用同一套序号 —— unified() 的 jumps 与 diff() 的
 * diffPaths 顺序、长度都一致，所以「第 i / n 处」在树里和文本里指同一处。
 * 游标只记在 diffCursor 一处，树视图按它同步，不再各自维护自己的下标。
 */
let diffCursor = -1

function stepDiff(delta) {
  const total = lastDiff ? lastDiff.diffPaths.length : 0
  if (!total) {
    toast(t('diff.noDiffToJump'))
    return
  }

  // 还没跳过时按方向取首 / 尾，不能直接套 (x + delta + n) % n：
  // -1 往回走会被算成倒数第二处
  if (diffCursor < 0) diffCursor = delta < 0 ? total - 1 : 0
  else diffCursor = (diffCursor + delta + total) % total

  if (state.view === 'text') {
    if (!jumpTextDiff(diffCursor)) {
      markCurrentRow(null)
      toast(t('diff.jumpHidden'))
    }
  } else {
    tree.syncDiffCursor(diffCursor)
  }

  dom.diffPos.textContent = t('diff.jumpHint', {
    i: diffCursor + 1,
    n: total,
  })
}

/**
 * 文本视图里跳到第 index 处差异。目标不在当前渲染出来的行里（例如分栏被
 * 截断）时返回 false，由调用方给出反馈。
 */
function jumpTextDiff(index) {
  if (!lastDiff || index < 0 || index >= diffTextJumps.length) return false
  const line = diffTextJumps[index]
  // 被「只看差异」折叠掉的目标（理论上不会有，差异行一定保留）
  if (line === undefined || line < 0) return false

  if (dom.outputCode.classList.contains('is-split')) {
    // 分栏折行后行高不一致，算不出像素位置，直接让那个元素滚进视野
    if (line >= diffSplitShown) return false
    const rows = dom.outputCode.querySelectorAll(':scope > .dl')
    const el = rows[line]
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    markCurrentRow(el)
    return true
  }

  const lh = textRowHeight()
  // 让目标行大致居中，滚动后由 scroll 事件触发重绘
  dom.output.scrollTop = Math.max(0, line * lh - dom.output.clientHeight / 2)
  paintTextRows(true)
  highlightDiffLine(line)
  return true
}

/** 标记当前跳到的那一行，并清掉上一次的。 */
function markCurrentRow(el) {
  dom.outputCode
    .querySelectorAll('.dl.is-current')
    .forEach((n) => n.classList.remove('is-current'))
  if (el) el.classList.add('is-current')
}

/** 统一视图里给当前行加标记。虚拟滚动只渲染视口那几十行，所以按相对下标取。 */
function highlightDiffLine(line) {
  const rows = dom.outputCode.querySelectorAll(':scope > .dl')
  markCurrentRow(rows[line - textFirst])
}

/**
 * 切换模式。两个模式共用输出面板，所以切换时要把上一个模式的产物清掉，
 * 否则会看到上一个模式留下的树。
 */
function switchMode(mode, opts) {
  const options = opts || {}
  state.mode = mode
  document.body.dataset.mode = mode

  dom.modeSwitch.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.mode === mode)
  })

  // 输出面板是共用的，切模式必须清干净
  dom.viewTree.textContent = ''
  clearText()
  dom.output.classList.remove('has-content')
  rendered.tree = null
  rendered.text = null
  tree.clearDiffNav()
  dom.diffPos.textContent = ''
  dom.searchCount.textContent = ''
  dom.search.value = ''

  if (mode === 'diff') {
    // 沿用当前视图（启动时传入存储的偏好），不要硬编码成树形
    switchView(options.view || state.view, { silent: options.silent })
    updateDiffStats()
    if (dom.inputA.value.trim() && dom.inputB.value.trim()) doDiff()
    else setStatus('idle', t('badge.idle'), t('diff.needBoth'))
  } else {
    lastDiff = null
    if (dom.input.value.trim()) doFormat()
    else setStatus('idle', t('badge.idle'), t('status.waiting'))
  }

  syncRatio()

  // 窄屏下每个模式的默认面板不一样
  if (isNarrow()) switchPane(mode === 'diff' ? 'diff-a' : 'input')

  if (!options.silent) savePrefs()
}

/* ══ 视图切换 ═══════════════════════════════════════ */

function switchView(view, opts) {
  const options = opts || {}
  state.view = view
  dom.workspace.dataset.view = view

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.classList.toggle('is-active', tab.dataset.view === view)
    tab.setAttribute('aria-selected', String(tab.dataset.view === view))
  })
  dom.viewTree.classList.toggle('is-active', view === 'tree')
  dom.viewText.classList.toggle('is-active', view === 'text')

  // 对比模式两个视图画的是同一份 diff 结果，只是呈现不同
  if (state.mode === 'diff') {
    syncRatio() // 树形与分栏文本用的分栏比例不同
    if (lastDiff) {
      if (view === 'text') {
        paintDiffText()
        // 切回来时把当前那一处标出来，序号与另一个视图保持一致
        if (diffCursor >= 0 && !jumpTextDiff(diffCursor)) {
          markCurrentRow(null)
        }
      } else {
        if (rendered.tree !== lastDiff.tree) {
          tree.render(lastDiff.tree)
          tree.setDiffPaths(lastDiff.diffPaths)
          tree.setDiffOnly(dom.diffOnly.checked)
          rendered.tree = lastDiff.tree
        }
        tree.syncDiffCursor(diffCursor)
      }
    }
    if (!options.silent) savePrefs()
    return
  }

  // 切到某个视图时才渲染它，省掉另一半的开销。
  // rendered 记着每个视图上次画的是什么，不一致才重画：
  // 文本视图跟着输出格式变，树形视图只跟着节点变（树与格式无关）。
  if (state.node) {
    if (view === 'text' && rendered.text !== renderKey()) {
      // formatted 可能是压缩结果，这里按当前设置重算一份常规排版。
      // 大文件走忙碌路径，算完把状态栏从「处理中」还原。
      const prev = snapshotStatus()
      withBusy(() => {
        state.formatted = emit(state.node)
        paintText(state.node, state.formatted)
        restoreStatus(prev)
      }, t('busy.layout'))
      rendered.text = renderKey()
    } else if (view === 'tree' && rendered.tree !== state.node) {
      tree.render(state.node)
      rendered.tree = state.node
      runSearch()
    }
  }
  if (!options.silent) savePrefs()
}

/* ══ 窄屏的面板切换 ═════════════════════════════════ */

/*
 * 手机上一次只显示一个面板（见 styles.css 的 640px media query）。
 * 宽屏时这个条是隐藏的，两个面板并排，所以这里的状态不影响宽屏。
 */
function switchPane(pane) {
  dom.workspace.dataset.pane = pane
  dom.paneSwitch.querySelectorAll('.pane-switch-btn').forEach((btn) => {
    const on = btn.dataset.pane === pane
    btn.classList.toggle('is-active', on)
    btn.setAttribute('aria-selected', String(on))
  })

  // 切到输出时按需补渲染：之前它是隐藏的，虚拟滚动量不到视口高度
  if (pane !== 'output') return

  if (state.mode === 'diff') {
    if (lastDiff && rendered.tree !== lastDiff.tree) {
      tree.render(lastDiff.tree)
      tree.setDiffPaths(lastDiff.diffPaths)
      tree.setDiffOnly(dom.diffOnly.checked)
      rendered.tree = lastDiff.tree
    }
    return
  }

  if (state.node) {
    textLineHeight = 0
    textFirst = -1
    if (state.view === 'text') paintTextRows(true)
    else if (rendered.tree !== state.node) {
      tree.render(state.node)
      rendered.tree = state.node
      runSearch()
    }
  }
}

dom.paneSwitch.querySelectorAll('.pane-switch-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchPane(btn.dataset.pane))
})

/* ══ 搜索 ═══════════════════════════════════════════ */

function runSearch() {
  const query = dom.search.value
  if (!query.trim()) {
    tree.clearSearch()
    dom.searchCount.textContent = ''
    return
  }
  const count = tree.search(query)
  dom.searchCount.textContent = count
    ? t('search.count', { n: `${count}${tree.truncated ? '+' : ''}` })
    : t('search.none')
  if (count) tree.step(1)
  updateSearchLabel()
}

function updateSearchLabel() {
  if (!tree.matches.length) return
  dom.searchCount.textContent = `${tree.matchIndex + 1} / ${tree.matches.length}${tree.truncated ? '+' : ''}`
}

/* ══ 复制 / 下载 / 文件 ═════════════════════════════ */

function copyText(text, okMessage) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => toast(okMessage))
      .catch(() => fallbackCopy(text, okMessage))
  } else {
    fallbackCopy(text, okMessage)
  }
}

// file:// 下 navigator.clipboard 常常不可用，退回 execCommand
function fallbackCopy(text, okMessage) {
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.cssText = 'position:fixed;top:-9999px'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch (_) {
    ok = false
  }
  ta.remove()
  toast(ok ? okMessage : t('toast.copyFailed'))
}

/**
 * 对比模式下这次「打开文件」是给哪一侧的；'a' / 'b' / null（null 表示
 * 格式化模式那个输入框）。点按钮或拖放时设定，读完即用。
 */
let diffUploadSide = null

function loadFile(file) {
  if (!file) return

  const MAX = 25 * 1024 * 1024
  if (file.size > MAX) {
    setStatus(
      'error',
      t('badge.tooLarge'),
      t('status.tooLarge', {
        size: formatBytes(file.size),
        limit: formatBytes(MAX),
      }),
    )
    return
  }

  // 读文件本身是异步的，但之后的解析与渲染是同步的，所以整段都算「忙」。
  // 大文件先把指示器摆出来，用户才知道点下去有反应了。
  const big = file.size >= BUSY_THRESHOLD
  if (big) {
    setBusy(true)
    setStatus(
      'busy',
      t('badge.reading'),
      t('status.reading', { name: file.name, size: formatBytes(file.size) }),
    )
  }

  const reader = new FileReader()
  reader.onload = async () => {
    const text = String(reader.result)
    const side = diffUploadSide
    diffUploadSide = null

    if (state.mode === 'diff' && side) {
      const el = side === 'a' ? dom.inputA : dom.inputB
      el.value = text
      updateDiffStats()

      if (big) {
        setStatus(
          'busy',
          t('badge.busy'),
          t('status.parsing', { name: file.name }),
        )
        await nextFrame()
      }
      setBusy(false)

      if (dom.inputA.value.trim() && dom.inputB.value.trim()) await doDiff()
      else setStatus('idle', t('badge.idle'), t('diff.needBoth'))
      toast(t('toast.loaded', { name: file.name }))
      return
    }

    dom.input.value = text
    renderGutter(true)
    updateInputStats()

    if (big) {
      setStatus(
        'busy',
        t('badge.busy'),
        t('status.parsing', { name: file.name }),
      )
      await nextFrame() // 让「处理中」先画出来
    }
    setBusy(false) // doFormat 内部会按需再开一次

    await doFormat()
    toast(t('toast.loaded', { name: file.name }))
  }
  reader.onerror = () => {
    diffUploadSide = null
    setBusy(false)
    setStatus(
      'error',
      t('badge.readFailed'),
      t('status.readFailed', { name: file.name }),
    )
  }
  reader.readAsText(file)
}

/* ══ 分栏拖动 ═══════════════════════════════════════ */

/**
 * 分栏 diff 要横向摆两列，左边的输入区就该让位，否则两列挤在一半宽度里很难读。
 *
 * 做法是给分栏状态单独记一个比例，而不是加一个「隐藏输入」的开关 ——
 * 分隔条本来就能拖，多一个控件反而多一处要理解的地方。两个比例各自记住，
 * 所以在任一状态下手动拖过的宽度都不会被另一个状态覆盖。
 */
const SPLIT_RATIO_DEFAULT = 0.24

/** 当前该用哪个比例：分栏 diff 时用窄的那个。 */
const inSplitLayout = () =>
  state.mode === 'diff' && state.view === 'text' && dom.diffSplit.checked

function applyRatio(ratio) {
  const clamped = Math.min(0.85, Math.max(0.15, ratio))
  if (inSplitLayout()) state.splitRatio = clamped
  else state.paneRatio = clamped

  // 两个模式各有一个输入面板，同一时刻只显示一个，两个都设省得切模式时再算
  $('pane-input').style.flex = `1 1 ${clamped * 100}%`
  $('pane-diff-input').style.flex = `1 1 ${clamped * 100}%`
  $('pane-output').style.flex = `1 1 ${(1 - clamped) * 100}%`
  gutterViewport = 0 // 输入面板宽高变了，缓存的可视高度作废
}

/** 当前生效的比例值。 */
const currentRatio = () =>
  inSplitLayout()
    ? state.splitRatio === undefined
      ? SPLIT_RATIO_DEFAULT
      : state.splitRatio
    : state.paneRatio === undefined
      ? 0.5
      : state.paneRatio

/** 按当前状态重新套用对应的比例。 */
function syncRatio() {
  applyRatio(currentRatio())
}

function initSplitter() {
  const splitter = $('splitter')
  let dragging = false

  const move = (clientX) => {
    const rect = dom.workspace.getBoundingClientRect()
    applyRatio((clientX - rect.left) / rect.width)
  }

  splitter.addEventListener('pointerdown', (event) => {
    dragging = true
    splitter.classList.add('is-dragging')
    document.body.classList.add('is-resizing')
    splitter.setPointerCapture(event.pointerId)
  })

  splitter.addEventListener('pointermove', (event) => {
    if (dragging) move(event.clientX)
  })

  splitter.addEventListener('pointerup', (event) => {
    dragging = false
    splitter.classList.remove('is-dragging')
    document.body.classList.remove('is-resizing')
    splitter.releasePointerCapture(event.pointerId)
    savePrefs()
  })

  // 键盘也能调整，方便无鼠标操作
  splitter.addEventListener('keydown', (event) => {
    const step = 0.02
    if (event.key === 'ArrowLeft') {
      applyRatio(currentRatio() - step)
      savePrefs()
    }
    if (event.key === 'ArrowRight') {
      applyRatio(currentRatio() + step)
      savePrefs()
    }
  })

  splitter.addEventListener('dblclick', () => {
    applyRatio(inSplitLayout() ? SPLIT_RATIO_DEFAULT : 0.5)
    savePrefs()
  })
}

/* ══ 主题 ═══════════════════════════════════════════ */

function syncThemeIcon() {
  const dark = document.documentElement.dataset.theme === 'dark'
  document.querySelector('[data-theme-icon]').textContent = dark ? '☀️' : '🌙'
  $('theme-toggle').title = dark
    ? t('top.theme.toLight')
    : t('top.theme.toDark')
}

/* ══ 示例数据 ═══════════════════════════════════════ */

const SAMPLE = `{
  "name": "JSON Formatter",
  "version": "1.0.0",
  "released": "2026-08-18",
  "features": ["格式化", "校验", "压缩", "树形浏览", "搜索"],
  "settings": {
    "indent": 2,
    "sortKeys": false,
    "theme": "auto",
    "limits": { "maxFileSize": 26214400, "chunkSize": 200 }
  },
  "maintainers": [
    { "name": "Ada", "commits": 128, "active": true },
    { "name": "Lin", "commits": 47, "active": false, "note": null }
  ],
  "stats": { "downloads": 1048576, "rating": 4.8, "bigInt": 9007199254740993 }
}`

/**
 * 对比模式的示例。刻意把几类差异都放进去，好让人一眼看出结构 diff 与
 * 文本 diff 的区别：
 *   - name 换了位置但值没变        → 不算差异（文本 diff 会报）
 *   - settings 的键序不同          → 只算「仅写法不同」
 *   - rating 4.8 → 4.80           → 只算「仅写法不同」
 *   - maintainers 中间插入 Sam     → 按 name 配对，Lin 不会被算成改动
 *   - bigInt ...993 → ...992      → 真的变了；这一处 JSON.parse 系的工具
 *                                    会漏报，因为双精度把两个数变成同一个
 */
const DIFF_SAMPLE_A = `{
  "name": "JSON Formatter",
  "version": "1.0.0",
  "settings": { "indent": 2, "theme": "auto", "sortKeys": false },
  "maintainers": [
    { "name": "Ada", "commits": 128, "active": true },
    { "name": "Lin", "commits": 47, "active": false }
  ],
  "stats": { "rating": 4.8, "bigInt": 9007199254740993 },
  "deprecated": ["oldApi"]
}`

const DIFF_SAMPLE_B = `{
  "version": "1.1.0",
  "name": "JSON Formatter",
  "settings": { "theme": "dark", "sortKeys": false, "indent": 2 },
  "maintainers": [
    { "name": "Ada", "commits": 164, "active": true },
    { "name": "Sam", "commits": 12, "active": true },
    { "name": "Lin", "commits": 47, "active": false }
  ],
  "stats": { "rating": 4.80, "bigInt": 9007199254740992 },
  "license": "MIT"
}`

/* ══ 事件绑定 ═══════════════════════════════════════ */

$('btn-format').addEventListener('click', doFormat)
$('btn-minify').addEventListener('click', doMinify)
$('btn-validate').addEventListener('click', doValidate)
$('btn-repair').addEventListener('click', doRepair)

$('btn-sample').addEventListener('click', () => {
  dom.input.value = SAMPLE
  renderGutter(true)
  updateInputStats()
  doFormat()
})

$('btn-clear').addEventListener('click', () => {
  dom.input.value = ''
  dom.search.value = ''
  dom.searchCount.textContent = ''
  renderGutter(true)
  updateInputStats()
  parseInput(false)
  dom.input.focus()
})

$('btn-upload').addEventListener('click', () => dom.fileInput.click())
dom.fileInput.addEventListener('change', (event) => {
  loadFile(event.target.files[0])
  event.target.value = '' // 允许连续载入同一个文件
})

$('btn-copy').addEventListener('click', () => {
  const text = state.mode === 'diff' ? diffPlainText() : state.formatted
  if (!text) {
    toast(t('toast.nothingToCopy'))
    return
  }
  copyText(text, t('toast.copied'))
})

$('btn-download').addEventListener('click', () => {
  const inDiff = state.mode === 'diff'
  const text = inDiff ? diffPlainText() : state.formatted
  if (!text) {
    toast(t('toast.nothingToDownload'))
    return
  }
  // diff 文本同时含 - 与 + 行，不是合法 JSON，所以给 .diff 后缀
  const ext = inDiff ? 'diff' : fileExt()
  const name = `${inDiff ? 'diff' : 'formatted'}.${ext}`
  const mime = inDiff
    ? 'text/plain'
    : ext === 'yaml'
      ? 'text/yaml'
      : 'application/json'
  const blob = new Blob([text], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
  toast(t('toast.downloading', { name }))
})

/**
 * 「全部展开」是所有操作里最重的一个：它要把懒渲染的节点全部兑现成 DOM。
 * 实测 2 MB 的文件铺到 2 万个节点要 1.7 秒，所以走忙碌指示，并且节点数
 * 有上限 —— 截断了就如实告诉用户，别让人以为已经全展开了。
 */
$('btn-expand').addEventListener('click', () => {
  if (!state.node) {
    toast(t('toast.nothingToExpand'))
    return
  }

  const prev = snapshotStatus()
  return withBusy(
    () => {
      const { expanded, truncated } = tree.expandAll()
      if (truncated) {
        setStatus(
          'warn',
          t('badge.partialExpand'),
          t('status.partialExpand', { n: expanded }),
        )
        toast(t('toast.partialExpand'))
      } else {
        restoreStatus(prev)
        toast(t('toast.expanded', { n: expanded }))
      }
    },
    t('busy.expand'),
    { force: true },
  )
})

$('btn-collapse').addEventListener('click', () => {
  if (!state.node) return
  const prev = snapshotStatus()
  return withBusy(
    () => {
      tree.collapseAll()
      restoreStatus(prev)
    },
    t('busy.collapse'),
    { force: true },
  )
})

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => switchView(tab.dataset.view))
})

/** 切换输出格式；silent 用于初始化时不触发重渲染与提示。 */
function setOutFormat(format, opts) {
  const options = opts || {}
  state.outFormat = format

  document.querySelectorAll('#output-format .seg-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.format === format)
  })

  if (options.silent) return

  invalidate() // 缓存的是另一种格式，作废
  savePrefs()

  return withBusy(
    () => {
      renderOutput()
      if (!state.node) return

      const from = formatLabel(state.inFormat)
      const to = formatLabel(format)
      // withBusy 把状态栏改成了「处理中」，这里要还原成结果说明
      setStatus(
        'ok',
        t('badge.valid'),
        from === to
          ? t('status.outAs', { to })
          : t('status.converted', { to, from }),
      )
      toast(
        from === to
          ? t('toast.outAs', { to })
          : t('toast.converted', { to, from }),
      )
    },
    t('busy.convert', { to: formatLabel(format) }),
  )
}

document.querySelectorAll('#output-format .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => setOutFormat(btn.dataset.format))
})

dom.inputFormat.addEventListener('change', () => {
  savePrefs()
  if (dom.input.value.trim()) doFormat()
})

dom.indent.addEventListener('change', () => {
  invalidate() // 缓存失效，切回另一个视图时重建
  renderOutput()
  savePrefs()
})

dom.sortKeys.addEventListener('change', () => {
  invalidate()
  renderOutput()
  savePrefs()
})

dom.langToggle.addEventListener('click', switchLang)

/* -- 对比模式 -- */

dom.modeSwitch.querySelectorAll('.seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn.dataset.mode !== state.mode) switchMode(btn.dataset.mode)
  })
})

$('btn-diff-run').addEventListener('click', doDiff)
$('diff-next').addEventListener('click', () => stepDiff(1))
$('diff-prev').addEventListener('click', () => stepDiff(-1))

dom.diffOnly.addEventListener('change', () => {
  tree.setDiffOnly(dom.diffOnly.checked)
  // 文本视图的过滤是重算行数组，不是 CSS 隐藏 —— 虚拟滚动要按新的行数记账
  if (state.mode === 'diff' && state.view === 'text') {
    paintDiffText()
    if (diffCursor >= 0 && !jumpTextDiff(diffCursor)) markCurrentRow(null)
  }
})

dom.diffSplit.addEventListener('change', () => {
  // 两种呈现的行数不一样（值变化在分栏里只占一行），所以游标要复位
  diffCursor = -1
  dom.diffPos.textContent = ''
  syncRatio() // 分栏要更宽，输入区让位
  savePrefs()
  if (state.mode === 'diff' && state.view === 'text') paintDiffText()
})

$('btn-swap').addEventListener('click', () => {
  const a = dom.inputA.value
  dom.inputA.value = dom.inputB.value
  dom.inputB.value = a
  toast(t('toast.swapped'))
  if (dom.inputA.value.trim() && dom.inputB.value.trim()) doDiff()
})

$('btn-diff-clear').addEventListener('click', () => {
  dom.inputA.value = ''
  dom.inputB.value = ''
  clearDiff()
  setStatus('idle', t('badge.idle'), t('diff.needBoth'))
  dom.inputA.focus()
})

$('btn-diff-sample').addEventListener('click', () => {
  dom.inputA.value = DIFF_SAMPLE_A
  dom.inputB.value = DIFF_SAMPLE_B
  doDiff()
})

dom.diffFormat.addEventListener('change', () => {
  savePrefs()
  if (dom.inputA.value.trim() && dom.inputB.value.trim()) doDiff()
})

// 每侧一个「打开文件」，共用那个隐藏的 file input
document.querySelectorAll('[data-upload-side]').forEach((btn) => {
  btn.addEventListener('click', () => {
    diffUploadSide = btn.dataset.uploadSide
    dom.fileInput.click()
  })
})

/**
 * A/B 两侧改动后自动重比，防抖。
 * 对比要解析两侧，成本约是格式化的两倍，所以阈值取两侧长度之和。
 */
let diffDebounce = 0
;[dom.inputA, dom.inputB].forEach((el) => {
  el.addEventListener('input', () => {
    updateDiffStats()
    clearTimeout(diffDebounce)
    if (!dom.inputA.value.trim() || !dom.inputB.value.trim()) return
    const total = dom.inputA.value.length + dom.inputB.value.length
    diffDebounce = setTimeout(doDiff, total > 200000 ? 800 : 300)
  })
})

// 拖放文件到某一侧
;[dom.inputA, dom.inputB].forEach((el) => {
  el.addEventListener('dragover', (event) => event.preventDefault())
  el.addEventListener('drop', (event) => {
    event.preventDefault()
    const file = event.dataTransfer.files && event.dataTransfer.files[0]
    if (!file) return
    diffUploadSide = el === dom.inputA ? 'a' : 'b'
    loadFile(file)
  })
})

$('theme-toggle').addEventListener('click', () => {
  const root = document.documentElement
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark'
  syncThemeIcon()
  savePrefs()
})

// 出错时跳到对应位置并选中该字符
dom.statusJump.addEventListener('click', () => {
  if (state.errorIndex < 0) return
  // 对比模式下错误可能在 A 或 B，parseSide 记下了是哪个框
  const box = state.errorEl || dom.input
  box.focus()
  box.setSelectionRange(
    state.errorIndex,
    Math.min(state.errorIndex + 1, box.value.length),
  )

  // 让出错行大致居中
  const before = box.value.slice(0, state.errorIndex).split('\n').length
  const lineHeight = parseFloat(getComputedStyle(box).lineHeight) || 20
  box.scrollTop = Math.max(0, (before - 1) * lineHeight - box.clientHeight / 2)
  if (box === dom.input) dom.gutter.scrollTop = box.scrollTop
})

/* -- 输入：防抖自动格式化 -- */

let debounce = 0
dom.input.addEventListener('input', () => {
  renderGutter()
  updateInputStats()
  clearTimeout(debounce)
  // 大输入时延长防抖，避免边打字边全量重解析
  const delay = dom.input.value.length > 200000 ? 800 : 300
  debounce = setTimeout(doFormat, delay)
})

/* -- 搜索框 -- */

let searchDebounce = 0
dom.search.addEventListener('input', () => {
  clearTimeout(searchDebounce)
  searchDebounce = setTimeout(runSearch, 200)
})

dom.search.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return
  event.preventDefault()
  tree.step(event.shiftKey ? -1 : 1)
  updateSearchLabel()
})

$('search-next').addEventListener('click', () => {
  tree.step(1)
  updateSearchLabel()
})
$('search-prev').addEventListener('click', () => {
  tree.step(-1)
  updateSearchLabel()
})

/* -- 拖放文件 -- */
;['dragenter', 'dragover'].forEach((type) => {
  dom.editor.addEventListener(type, (event) => {
    event.preventDefault()
    dom.editor.classList.add('is-dropping')
  })
})
;['dragleave', 'dragend'].forEach((type) => {
  dom.editor.addEventListener(type, (event) => {
    if (event.target === dom.editor || event.target === dom.input) {
      dom.editor.classList.remove('is-dropping')
    }
  })
})

dom.editor.addEventListener('drop', (event) => {
  event.preventDefault()
  dom.editor.classList.remove('is-dropping')
  const file = event.dataTransfer.files && event.dataTransfer.files[0]
  if (file) loadFile(file)
})

/* -- 快捷键 -- */

document.addEventListener('keydown', (event) => {
  const mod = event.metaKey || event.ctrlKey
  if (!mod) return

  switch (event.key) {
    case 'Enter':
      event.preventDefault()
      if (state.mode === 'diff') doDiff()
      else doFormat()
      break
    case 'm':
      if (state.mode === 'diff') break // 对比模式没有压缩
      event.preventDefault()
      doMinify()
      break
    case 'f':
      if (state.view === 'tree') {
        event.preventDefault()
        dom.search.focus()
        dom.search.select()
      }
      break
    case 's':
      event.preventDefault()
      $('btn-download').click()
      break
  }
})

/* ══ 启动 ═══════════════════════════════════════════ */

// 先铺语言，再读偏好 —— loadPrefs 里 syncThemeIcon 要用到词条
applyI18n()
loadPrefs()
syncRatio()
initSplitter()
renderGutter()
updateInputStats()
// 模式和视图放最后：switchMode 会触发解析与渲染，得等上面都就绪。
// 加载偏好期间用 silent，避免把还没完全恢复的设置写回存储。
if (savedMode) {
  switchMode(savedMode, { silent: true, view: savedView || state.view })
} else if (savedView) {
  switchView(savedView, { silent: true })
}
if (state.mode === 'diff') dom.inputA.focus()
else dom.input.focus()
