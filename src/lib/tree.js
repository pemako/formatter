/**
 * 可折叠的 JSON 树形视图。
 *
 * 子节点采用懒渲染：只有展开过的节点才会真正创建 DOM，
 * 因此打开几 MB 的文件时首屏依然很快。
 * 超长的数组/对象按批次渲染（每批 200 条），末尾给一个「显示更多」按钮。
 *
 * 搜索走的是数据模型而不是 DOM，所以折叠着的分支同样能被搜到，
 * 命中后再按路径把祖先逐层展开。
 *
 * 也用来渲染 diff.js 产出的合并树：那仍是合法的节点树，只是每个节点多挂
 * 一个 _diff。带 _diff 时本视图改变两处行为 —— 自动展开的依据从「深度」
 * 换成「这条路径上有没有差异」，以及值变化的标量渲染成「旧 → 新」。
 */
import { quote } from './formatter.js'
import { t } from './i18n.js'

const CHUNK = 200 // 每批渲染的子节点数
const AUTO_EXPAND_DEPTH = 2 // 初始自动展开的层数
const PREVIEW_LIMIT = 60 // 折叠时预览文本的最大长度

/**
 * 「全部展开」最多新建多少个 DOM 节点。
 *
 * 展开的代价全在 DOM。实测无上限时 10 MB 的文件要 4.9 秒（里面有个 9518 项
 * 的数组被整个兑现）；限到 5000 个节点约 0.5 秒，而视口一屏也就 40 行左右，
 * 五千行已经远超能看的量。需要定位就用搜索，不必把整棵树铺开。
 * 超限时如实报告，让调用方提示用户，而不是假装展开完了。
 */
const MAX_EXPAND_NODES = 5000

/* ── 辅助 ─────────────────────────────────────────── */

const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/** 折叠状态下显示的内容摘要，如 {name: "Ada", age: 36, …} */
function preview(node) {
  if (node.t === 'object') {
    if (node.entries.length === 0) return '{}'
    const parts = []
    let len = 0
    for (const e of node.entries) {
      const part = `${e.key}: ${scalarText(e.value)}`
      if (len + part.length > PREVIEW_LIMIT) {
        parts.push('…')
        break
      }
      parts.push(part)
      len += part.length + 2
    }
    return `{ ${parts.join(', ')} }`
  }
  if (node.items.length === 0) return '[]'
  const parts = []
  let len = 0
  for (const item of node.items) {
    const part = scalarText(item)
    if (len + part.length > PREVIEW_LIMIT) {
      parts.push('…')
      break
    }
    parts.push(part)
    len += part.length + 2
  }
  return `[ ${parts.join(', ')} ]`
}

function scalarText(node) {
  switch (node.t) {
    case 'object':
      return node.entries.length ? '{…}' : '{}'
    case 'array':
      return node.items.length ? '[…]' : '[]'
    case 'string':
      return JSON.stringify(
        node.v.length > 24 ? node.v.slice(0, 24) + '…' : node.v,
      )
    case 'number':
      return node.raw
    case 'bool':
      return node.v ? 'true' : 'false'
    case 'null':
      return 'null'
  }
}

const isBranch = (node) => node.t === 'object' || node.t === 'array'

const childCount = (node) =>
  node.t === 'object'
    ? node.entries.length
    : node.t === 'array'
      ? node.items.length
      : 0

/** 取第 i 个子节点的 {key, node}；key 对数组来说是下标。 */
function childAt(node, i) {
  return node.t === 'object'
    ? { key: node.entries[i].key, node: node.entries[i].value }
    : { key: i, node: node.items[i] }
}

/** 把路径数组转成 JSONPath 形式：$.users[0].name */
function pathToString(path) {
  let out = '$'
  for (const seg of path) {
    if (typeof seg === 'number') out += `[${seg}]`
    else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(seg)) out += `.${seg}`
    else out += `[${JSON.stringify(seg)}]`
  }
  return out
}

/* ── 视图 ─────────────────────────────────────────── */

class TreeView {
  constructor(container, hooks) {
    this.container = container
    this.hooks = hooks || {}
    this.root = null
    this.matches = []
    this.matchIndex = -1
    this.diffPaths = []
    this.diffIndex = -1
    this.nodesBuilt = 0

    // 展开/折叠、复制路径统一走事件委托，避免给每行都挂监听
    container.addEventListener('click', (event) => {
      const twisty = event.target.closest('.twisty')
      if (twisty) {
        const nodeEl = twisty.closest('.node')
        this.toggle(nodeEl, !nodeEl.classList.contains('is-collapsed'))
        return
      }
      const copyBtn = event.target.closest('.copy-path')
      if (copyBtn) {
        const nodeEl = copyBtn.closest('.node')
        if (this.hooks.onCopyPath) this.hooks.onCopyPath(nodeEl.dataset.path)
      }
    })
  }

  /* -- 渲染 -- */

  render(rootNode) {
    this.root = rootNode
    this.clearSearch()
    this.clearDiffNav()
    this.nodesBuilt = 0 // diff 模式下的自动展开预算计数
    this.container.textContent = ''
    this.container.appendChild(this.buildNode(rootNode, null, [], 0))
  }

  /**
   * 造一行（外加一个懒填充的子节点容器）。
   * @param {object} node   数据节点
   * @param {string|number|null} key  在父节点中的键；根节点为 null
   * @param {Array} path    从根到本节点的路径
   * @param {number} depth
   */
  buildNode(node, key, path, depth) {
    const wrap = el('div', 'node')
    wrap.dataset.path = pathToString(path)
    wrap._node = node
    wrap._path = path
    wrap._depth = depth

    // diff 标注：status 交给 CSS 上色，hasDiff 供「只看差异」过滤与自动展开用
    const d = node._diff
    if (d) {
      wrap.dataset.diff = d.status
      if (d.hasDiff) wrap.dataset.hasdiff = '1'
      this.nodesBuilt++
    }

    const row = el('div', 'node-row')

    if (isBranch(node) && childCount(node) > 0) {
      row.appendChild(el('button', 'twisty'))
    } else {
      row.appendChild(el('div', 'twisty-spacer'))
    }

    if (key !== null) {
      const keyText = typeof key === 'number' ? `${key}` : quote(key)
      const keyEl = el(
        'span',
        typeof key === 'number' ? 'tok-punct node-key' : 'tok-key node-key',
        keyText,
      )
      row.appendChild(keyEl)
      row.appendChild(el('span', 'tok-punct', ':'))
    }

    if (isBranch(node)) {
      const n = childCount(node)
      const open = node.t === 'object' ? '{' : '['
      const close = node.t === 'object' ? '}' : ']'

      row.appendChild(el('span', 'tok-punct', n ? open : open + close))
      if (n) {
        row.appendChild(
          el(
            'span',
            'node-count',
            node.t === 'object'
              ? t('tree.keys', { n })
              : t('tree.items', { n }),
          ),
        )
        row.appendChild(el('span', 'node-preview', preview(node)))
        row.appendChild(el('span', 'tok-punct node-close', close))
      }
      // 容器换了类型（对象变数组之类）时标出原来是什么，
      // 否则行上只剩新类型的括号，看不出变化在哪
      if (d && d.status === 'changed' && d.a) {
        row.appendChild(
          el('span', 'diff-was', t('diff.was', { what: scalarText(d.a) })),
        )
      }
    } else {
      row.appendChild(this.buildScalar(node))
    }

    const copyBtn = el('button', 'copy-path', '⧉')
    copyBtn.title = t('tree.copyPath')
    row.appendChild(copyBtn)

    wrap.appendChild(row)

    if (isBranch(node) && childCount(node) > 0) {
      wrap.appendChild(el('div', 'node-children'))
      // diff 模式下按「这条路径有没有差异」决定展开，而不是按深度 ——
      // 差异可能藏在很深的地方，按深度展开等于让用户自己去找。
      // 仍受预算约束：差异极多时不能把整棵树都铺开。
      const shouldExpand = d
        ? d.hasDiff && this.nodesBuilt < MAX_EXPAND_NODES
        : depth < AUTO_EXPAND_DEPTH
      if (shouldExpand) this.fill(wrap)
      else wrap.classList.add('is-collapsed')
    }
    return wrap
  }

  /**
   * 标量的显示元素。
   *
   * 值发生变化时渲染成「旧 → 新」。注意 .node-value 必须留在「新」那一侧：
   * 搜索高亮与 showMatch 都是按这个类找目标的。
   */
  buildScalar(node) {
    const d = node._diff
    if (d && d.status === 'changed' && d.a && !isBranch(d.a)) {
      const wrap = el('span', 'diff-change')
      wrap.appendChild(this.scalarSpan(d.a, 'diff-old'))
      wrap.appendChild(el('span', 'diff-arrow', '→'))
      wrap.appendChild(this.scalarSpan(d.b, 'node-value'))
      return wrap
    }
    return this.scalarSpan(node, 'node-value')
  }

  scalarSpan(node, extra) {
    switch (node.t) {
      case 'string':
        return el('span', `tok-string ${extra}`, quote(node.v))
      case 'number':
        return el('span', `tok-number ${extra}`, node.raw)
      case 'bool':
        return el('span', `tok-bool ${extra}`, node.v ? 'true' : 'false')
      default:
        return el('span', `tok-null ${extra}`, 'null')
    }
  }

  /** 往子容器里再填一批子节点（首次调用即完成懒渲染）。 */
  fill(nodeEl) {
    const box = nodeEl.querySelector(':scope > .node-children')
    if (!box) return // 叶子节点没有子容器

    const node = nodeEl._node
    const total = childCount(node)
    const start = box._filled || 0
    if (start >= total) return

    const end = Math.min(start + CHUNK, total)
    const frag = document.createDocumentFragment()

    for (let i = start; i < end; i++) {
      const { key, node: child } = childAt(node, i)
      frag.appendChild(
        this.buildNode(child, key, nodeEl._path.concat(key), nodeEl._depth + 1),
      )
    }

    const oldMore = box.querySelector(':scope > .more-btn')
    if (oldMore) oldMore.remove()

    box.appendChild(frag)
    box._filled = end

    if (end < total) {
      const more = el(
        'button',
        'btn more-btn',
        t('tree.more', { n: total - end }),
      )
      more.addEventListener('click', () => this.fill(nodeEl))
      box.appendChild(more)
    }
  }

  /* -- 展开 / 折叠 -- */

  toggle(nodeEl, collapse) {
    if (collapse) {
      nodeEl.classList.add('is-collapsed')
    } else {
      this.fill(nodeEl) // 懒渲染在这里兑现
      nodeEl.classList.remove('is-collapsed')
    }
  }

  /**
   * 全部展开，广度优先，受 MAX_EXPAND_NODES 预算约束。
   *
   * 两处必须注意：
   *
   * 1) 用显式工作队列，不要反复 querySelectorAll 整个容器。展开会不断长出
   *    新节点，每轮全量扫一遍是 O(n) × 轮数 —— 实测 1 MB 要 5.6 秒、
   *    2 MB 要 17 秒，数据翻倍耗时翻三倍。
   *
   * 2) 预算按「实际建出的 DOM 节点」算，不能只数分支。超长数组是分批懒渲染
   *    的（每批 200），若为了展开把上万项全兑现，批次机制就失效了：10 MB 的
   *    样本里有个 9518 项的数组，整个兑现要 4 秒。超出预算的批次保留
   *    「显示更多」按钮。
   *
   * @returns {{expanded: number, truncated: boolean}}
   */
  expandAll() {
    const root = this.container.querySelector(':scope > .node')
    if (!root) return { expanded: 0, truncated: false }

    let budget = MAX_EXPAND_NODES // 还能建多少个 DOM 节点
    let expanded = 0 // 展开了多少个分支
    let truncated = false

    // 广度优先：用队列头出、尾进。深度优先会让一个上万项的数组把预算吃光，
    // 结果只展开了两个分支；按层推进则先把浅层铺开，符合「看结构」的直觉。
    const queue = [root]
    let head = 0

    while (head < queue.length && budget > 0) {
      const nodeEl = queue[head++]
      const box = nodeEl.querySelector(':scope > .node-children')
      if (!box) continue // 叶子，没有可展开的东西

      const total = childCount(nodeEl._node)
      // 单个分支最多花掉剩余预算的一半：否则一个上万项的数组会把预算吃光，
      // 结果「全部展开」只展开了两三个分支，别的分支一个没动。
      // 一半这个比例保证了每一层都还有余额往下走。
      let allow = Math.max(CHUNK, Math.floor(budget / 2))
      let guard = 0
      while (
        (box._filled || 0) < total &&
        allow > 0 &&
        budget > 0 &&
        guard++ < 100000
      ) {
        const before = box._filled || 0
        this.fill(nodeEl)
        const built = (box._filled || 0) - before
        budget -= built
        allow -= built
      }
      if ((box._filled || 0) < total) truncated = true

      nodeEl.classList.remove('is-collapsed')
      expanded++

      // 只看直接子节点，逐层入队；每个节点因此只被访问一次
      const children = box.querySelectorAll(':scope > .node')
      for (let i = 0; i < children.length; i++) queue.push(children[i])
    }

    if (head < queue.length) truncated = true
    return { expanded, truncated }
  }

  /**
   * 全部折叠。
   *
   * 不去遍历已经铺开的成千上万个节点加 class —— 那样 DOM 还全留着，
   * 后续每次查询都得从中筛。直接重建一棵最小的树：只画根，子节点
   * 一律折叠且不预先兑现，等用户点开再渲染。
   */
  collapseAll() {
    if (!this.root) return

    this.clearSearch()
    this.clearDiffNav()
    this.nodesBuilt = 0
    this.container.textContent = ''
    // depth 传 AUTO_EXPAND_DEPTH，让 buildNode 里的自动展开判断直接不成立，
    // 于是根的子节点只建壳、不填充 —— 这才是真正的「全部折叠」
    const root = this.buildNode(this.root, null, [], AUTO_EXPAND_DEPTH)
    this.container.appendChild(root)

    // 根自己要展开，否则界面上只剩一行
    this.toggle(root, false)
  }

  /* -- 搜索 -- */

  /**
   * 在数据模型里搜索，返回命中数。
   * 键和标量值都参与匹配，大小写不敏感。
   */
  search(query) {
    this.clearSearch()
    const needle = query.trim().toLowerCase()
    if (!needle || !this.root) return 0

    const matches = []
    const LIMIT = 2000 // 命中过多时截断，避免展开整棵树把页面卡住

    const walk = (node, path) => {
      if (matches.length >= LIMIT) return

      if (node.t === 'object') {
        for (const entry of node.entries) {
          const childPath = path.concat(entry.key)
          if (entry.key.toLowerCase().includes(needle)) {
            matches.push({ path: childPath, where: 'key' })
          }
          walk(entry.value, childPath)
        }
        return
      }
      if (node.t === 'array') {
        node.items.forEach((item, i) => walk(item, path.concat(i)))
        return
      }
      const text =
        node.t === 'string'
          ? node.v
          : node.t === 'number'
            ? node.raw
            : node.t === 'bool'
              ? String(node.v)
              : 'null'
      if (text.toLowerCase().includes(needle)) {
        matches.push({ path, where: 'value' })
      }
    }

    walk(this.root, [])

    this.matches = matches
    this.needle = needle
    this.matchIndex = -1
    this.truncated = matches.length >= LIMIT
    return matches.length
  }

  clearSearch() {
    this.matches = []
    this.matchIndex = -1
    this.needle = ''
    this.truncated = false
    this.container.querySelectorAll('mark.hit').forEach((mark) => {
      const parent = mark.parentNode
      parent.replaceChild(document.createTextNode(mark.textContent), mark)
      parent.normalize()
    })
  }

  /** 跳到第 delta 步之后的命中（delta 为 +1 / -1）。 */
  step(delta) {
    if (!this.matches.length) return null
    this.matchIndex =
      (this.matchIndex + delta + this.matches.length) % this.matches.length
    this.showMatch(this.matchIndex)
    return this.matchIndex
  }

  showMatch(index) {
    const match = this.matches[index]
    if (!match) return

    this.container
      .querySelectorAll('mark.hit')
      .forEach((m) => m.classList.remove('is-current'))

    const nodeEl = this.reveal(match.path)
    if (!nodeEl) return

    const row = nodeEl.querySelector(':scope > .node-row')
    const target = row.querySelector(
      match.where === 'key' ? '.node-key' : '.node-value',
    )
    if (target) this.highlight(target, true)

    row.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  /** 沿路径把祖先逐层展开（含按需加载后续批次），返回目标节点元素。 */
  reveal(path) {
    let nodeEl = this.container.querySelector(':scope > .node')
    if (!nodeEl) return null

    for (const seg of path) {
      // 走到这里 nodeEl 一定是分支（路径还没走完），但叶子节点没有
      // .node-children 容器，防一手避免后面读 _filled 时崩掉
      const box = nodeEl.querySelector(':scope > .node-children')
      if (!box) return null

      this.toggle(nodeEl, false)

      const node = nodeEl._node
      const index =
        typeof seg === 'number'
          ? seg
          : node.entries.findIndex((e) => e.key === seg)
      if (index < 0) return null

      // 目标还没渲染到，就继续加载后续批次
      let guard = 0
      while ((box._filled || 0) <= index && guard++ < 1000) this.fill(nodeEl)

      const children = box.querySelectorAll(':scope > .node')
      nodeEl = children[index]
      if (!nodeEl) return null
    }

    // 目标本身若是分支，展开它，好让命中行连带内容一起可见
    if (nodeEl.querySelector(':scope > .node-children'))
      this.toggle(nodeEl, false)
    return nodeEl
  }

  /* -- 差异跳转 -- */

  /**
   * 交给视图一份「有差异的路径」列表（diff() 的 diffPaths），
   * 之后 stepDiff 就能沿着它跳。路径复用 reveal，所以折叠着的差异也能跳到。
   */
  setDiffPaths(paths) {
    this.diffPaths = paths || []
    this.diffIndex = -1
  }

  clearDiffNav() {
    this.diffPaths = []
    this.diffIndex = -1
  }

  /**
   * 跳到指定序号的差异并标出来。index 为 -1 时只清掉当前标记。
   * 应用层用它让两个视图共用同一个差异游标，不必各自维护下标。
   */
  syncDiffCursor(index) {
    this.container
      .querySelectorAll('.node.is-current-diff')
      .forEach((el2) => el2.classList.remove('is-current-diff'))

    if (
      index < 0 ||
      !this.diffPaths ||
      !this.diffPaths.length ||
      index >= this.diffPaths.length
    ) {
      this.diffIndex = -1
      return -1
    }

    this.diffIndex = index
    const nodeEl = this.reveal(this.diffPaths[index])
    if (nodeEl) {
      nodeEl.classList.add('is-current-diff')
      nodeEl
        .querySelector(':scope > .node-row')
        .scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
    return this.diffIndex
  }

  /** 跳到第 delta 步之后的差异（delta 为 +1 / -1），返回当前序号。 */
  stepDiff(delta) {
    if (!this.diffPaths || !this.diffPaths.length) return -1

    const n = this.diffPaths.length
    // 还没跳过时不能直接套取模：-1 往回走会被算成倒数第二处
    const next =
      this.diffIndex < 0
        ? delta < 0
          ? n - 1
          : 0
        : (this.diffIndex + delta + n) % n
    return this.syncDiffCursor(next)
  }

  /** 「只看差异」：靠 CSS 过滤，不重建 DOM。 */
  setDiffOnly(on) {
    this.container.classList.toggle('is-diff-only', !!on)
  }

  /** 把元素里所有匹配 needle 的片段包进 <mark>。 */
  highlight(target, current) {
    if (!this.needle) return
    const text = target.textContent
    const lower = text.toLowerCase()

    let from = 0
    const frag = document.createDocumentFragment()
    for (;;) {
      const at = lower.indexOf(this.needle, from)
      if (at === -1) break
      if (at > from)
        frag.appendChild(document.createTextNode(text.slice(from, at)))
      const mark = el(
        'mark',
        current ? 'hit is-current' : 'hit',
        text.substr(at, this.needle.length),
      )
      frag.appendChild(mark)
      from = at + this.needle.length
    }
    if (from === 0) return // 没匹配上（例如引号导致的偏差）
    if (from < text.length)
      frag.appendChild(document.createTextNode(text.slice(from)))

    target.textContent = ''
    target.appendChild(frag)
  }
}

export { TreeView, pathToString }
