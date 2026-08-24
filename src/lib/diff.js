/**
 * 结构 diff：比较两棵节点树，产出一棵带差异标注的合并树。
 *
 * 为什么不做文本 diff：JSON / YAML 的键序与缩进都不影响语义，按行比会把
 * 「同一份数据换个写法」报成大面积差异。实测同一份数据调整键序与缩进后，
 * 文本行 diff 说 4/6 行不同，结构 diff 说完全相同。而且节点树是 JSON 与
 * YAML 共用的，所以结构 diff 顺带支持跨格式比较 —— 文本 diff 做不到。
 *
 * 五种状态：
 *   same      两侧完全一致（连字面量都一样）
 *   format    语义相同、写法不同 —— 1.0↔1、1e3↔1000、键序、JSON↔YAML
 *   changed   值或类型不同
 *   added     只在 B
 *   removed   只在 A
 *
 * format 单独成一类是这个项目独有的能力：解析器保留了数字的原始字面量，
 * 所以能区分「换个写法」和「真的变了」。反过来说，基于 JSON.parse 的
 * diff 工具会把 9007199254740993 和 ...992 当成相同（双精度丢精度），
 * 而这里能抓到 —— 见 numbersEqual。
 *
 * 合并树可以直接交给 tree.js 渲染：它仍是合法的节点树，只是每个节点上
 * 多挂一个 _diff。unified() 则把同一棵合并树渲染成 git diff 那种单列文本，
 * 所以两个视图报的永远是同一份结果。
 */
import { serialize, quote, escapeHtml } from './formatter.js'

/**
 * 数组用 LCS 对齐时的预算，按「表格单元数」算而不是长度。
 *
 * LCS 是 O(n·m)。实测 2 MB 样本里最大的数组有 1838 个元素，自比是 340 万
 * 单元、十几毫秒，可以接受；但 20 MB 样本里那个 9518 元素的数组就是 9000 万
 * 单元、几百 MB 内存，不行。超预算就退回按下标比，并在结果里如实标记
 * degraded —— 宁可说清楚降级了，也不要假装做完了完整比对。
 */
const LCS_BUDGET = 4_000_000

const isBranch = (n) => n.t === 'object' || n.t === 'array'

/*
 * 内部分隔符。用于拼「键名 + 出现序号」以及把键序压成一个字符串来比较。
 * 取一个 JSON 键里不可能出现的字符，这样 {"a#0": …} 这种键不会和
 * 「第 0 个 a」撞上。写成 \u0000 而不是直接敲控制字符 —— 后者会让整个
 * 源文件被 grep 之类的工具当成二进制。
 */
const SEP = '\u0000'

/* ── 值比较 ───────────────────────────────────────── */

/**
 * 两个数字字面量是否表示同一个值。
 *
 * 纯整数走 BigInt 精确比较，这样 9007199254740993 与 ...992 不会被误判成
 * 相同 —— Number() 会把它们都变成 ...992。带小数点或指数的走 Number，
 * 浮点本来就无法精确比较，这一层到此为止。
 */
function numbersEqual(rawA, rawB) {
  if (rawA === rawB) return true
  const plainInt = /^[-+]?\d+$/
  if (plainInt.test(rawA) && plainInt.test(rawB)) {
    try {
      return BigInt(rawA) === BigInt(rawB)
    } catch (_) {
      return false
    }
  }
  return Number(rawA) === Number(rawB)
}

/** 标量的语义标识，用于数组对齐：写法不同但值相同的应当能配上对。 */
function scalarKey(n) {
  switch (n.t) {
    case 'string':
      return 's:' + n.v
    case 'number':
      // 归一化：1.0 / 1e0 / 1 都落到同一个键
      return (
        'n:' +
        (/^[-+]?\d+$/.test(n.raw) ? BigInt(n.raw).toString() : Number(n.raw))
      )
    case 'bool':
      return 'b:' + n.v
    default:
      return 'null'
  }
}

/**
 * 节点的语义标识，用于数组对齐。
 * 对象按键排序后序列化，所以键序不同不影响配对。
 */
function semKey(n) {
  if (!isBranch(n)) return scalarKey(n)
  // sortKeys 消掉键序差异；数字的字面量差异这里保留，
  // 配上对之后再由 diffNode 判成 format，不影响对齐质量
  return serialize(n, { indent: '', sortKeys: true })
}

/* ── 顺序合并 ─────────────────────────────────────── */

/**
 * 合并两个有序标识列表，尽量同时保住两边的顺序。
 *
 * 以 B（改动后）的顺序为主干，A 独有的标识插在它在 A 里的后继之前 ——
 * 这样被删掉的键会出现在它原来的位置附近，而不是全被扫到末尾。
 * 对象键与「按主键配对的数组」用的是同一套逻辑，所以共用。
 */
function mergeOrder(aIds, bIds) {
  const inB = new Set(bIds)
  const aPos = new Map()
  aIds.forEach((id, i) => {
    if (!aPos.has(id)) aPos.set(id, i)
  })

  const out = []
  const done = new Set()
  let ai = 0

  const emit = (id) => {
    if (done.has(id)) return
    done.add(id)
    out.push(id)
  }

  for (const id of bIds) {
    if (aPos.has(id)) {
      // 把 A 里排在它之前、且 B 中没有的先吐出来
      const stop = aPos.get(id)
      while (ai < stop) {
        const aid = aIds[ai++]
        if (!inB.has(aid)) emit(aid)
      }
      if (ai === stop) ai++
    }
    emit(id)
  }
  while (ai < aIds.length) {
    const aid = aIds[ai++]
    if (!inB.has(aid)) emit(aid)
  }
  return out
}

/* ── 数组对齐 ─────────────────────────────────────── */

/**
 * 在数组元素里找一个能当主键的字段：两侧都有、值是标量、且各自不重复。
 *
 * 真实数据里的数组多半是记录列表，按 id / sku / email 这类字段配对远比按
 * 下标准 —— 中间插一条记录不该让后面全部标成改动。字段名不硬编码，
 * 扫一遍取第一个满足条件的，这样领域特有的键也能用上。
 */
function findKeyField(aItems, bItems) {
  if (!aItems.length || !bItems.length) return null
  if (!aItems.every((n) => n.t === 'object')) return null
  if (!bItems.every((n) => n.t === 'object')) return null

  const candidates = aItems[0].entries
    .filter((e) => !isBranch(e.value))
    .map((e) => e.key)

  for (const field of candidates) {
    const ids = (items) => {
      const out = []
      for (const it of items) {
        const e = it.entries.find((x) => x.key === field)
        if (!e || isBranch(e.value)) return null
        out.push(scalarKey(e.value))
      }
      return out
    }
    const av = ids(aItems)
    if (!av || new Set(av).size !== av.length) continue
    const bv = ids(bItems)
    if (!bv || new Set(bv).size !== bv.length) continue
    return { field, av, bv }
  }
  return null
}

/**
 * LCS 对齐，返回操作序列 [{op, ai, bi}]。
 * 调用方负责保证 n·m 在预算内。
 */
function lcsAlign(aIds, bIds) {
  const n = aIds.length
  const m = bIds.length
  const w = m + 1
  const dp = new Int32Array((n + 1) * w)

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] =
        aIds[i] === bIds[j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
    }
  }

  const ops = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (aIds[i] === bIds[j]) {
      ops.push({ op: 'match', ai: i++, bi: j++ })
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      ops.push({ op: 'del', ai: i++, bi: -1 })
    } else {
      ops.push({ op: 'add', ai: -1, bi: j++ })
    }
  }
  while (i < n) ops.push({ op: 'del', ai: i++, bi: -1 })
  while (j < m) ops.push({ op: 'add', ai: -1, bi: j++ })
  return ops
}

/** 按下标一一对应，长出来的那侧多出的算增/删。 */
function indexAlign(n, m) {
  const ops = []
  const common = Math.min(n, m)
  for (let i = 0; i < common; i++) ops.push({ op: 'match', ai: i, bi: i })
  for (let i = common; i < n; i++) ops.push({ op: 'del', ai: i, bi: -1 })
  for (let j = common; j < m; j++) ops.push({ op: 'add', ai: -1, bi: j })
  return ops
}

/* ── 主体 ─────────────────────────────────────────── */

/**
 * @param {object} a A 侧节点树
 * @param {object} b B 侧节点树
 * @returns {{tree: object, summary: object, diffPaths: Array, degraded: Array}}
 *   tree       合并树，每个节点挂 _diff = {status, hasDiff, a, b}
 *   summary    {added, removed, changed, format, total}
 *   diffPaths  有差异的节点路径，按文档顺序 —— 供「下一个差异」跳转
 *   degraded   因超预算退回按下标比的数组路径
 */
export function diff(a, b) {
  const summary = { added: 0, removed: 0, changed: 0, format: 0, total: 0 }
  const diffPaths = []
  const degraded = []

  /** 记一笔差异。容器因后代有差异而 hasDiff 的情况不计入，只计自身的判定。 */
  function tally(status, path) {
    if (status === 'same') return
    summary[status]++
    summary.total++
    diffPaths.push(path)
  }

  /** 整棵子树只在一侧存在。不再往下递归 —— 整块增删，一处差异。 */
  function wholeSide(node, status, path) {
    tally(status, path)
    return {
      ...node,
      _diff: {
        status,
        hasDiff: true,
        a: status === 'removed' ? node : null,
        b: status === 'added' ? node : null,
      },
    }
  }

  function diffNode(na, nb, path) {
    // 类型不同：整体算改动，不逐层比（object 变 array 没有可配对的内部结构）
    if (na.t !== nb.t) {
      tally('changed', path)
      return {
        ...nb,
        _diff: { status: 'changed', hasDiff: true, a: na, b: nb },
      }
    }

    if (na.t === 'object') return diffObject(na, nb, path)
    if (na.t === 'array') return diffArray(na, nb, path)

    // 标量
    let status = 'same'
    if (na.t === 'number') {
      if (na.raw !== nb.raw) {
        status = numbersEqual(na.raw, nb.raw) ? 'format' : 'changed'
      }
    } else if (na.t === 'string') {
      if (na.v !== nb.v) status = 'changed'
    } else if (na.t === 'bool') {
      if (na.v !== nb.v) status = 'changed'
    }
    // null 恒等

    tally(status, path)
    return {
      ...nb,
      _diff: { status, hasDiff: status !== 'same', a: na, b: nb },
    }
  }

  function diffObject(na, nb, path) {
    // 重复键要保留（解析器不丢它们），所以标识带上出现序号：
    // {"a":1,"a":2} 的两个 a 分别是 a\0#0 与 a\0#1，按位置配对
    const idsOf = (entries) => {
      const seen = new Map()
      return entries.map((e) => {
        const n = seen.get(e.key) || 0
        seen.set(e.key, n + 1)
        return e.key + SEP + '#' + n
      })
    }
    const aIds = idsOf(na.entries)
    const bIds = idsOf(nb.entries)
    const aMap = new Map(aIds.map((id, i) => [id, na.entries[i]]))
    const bMap = new Map(bIds.map((id, i) => [id, nb.entries[i]]))

    const order = mergeOrder(aIds, bIds)
    // 键集合相同但顺序不同 —— 语义没变，只是写法不同。
    //
    // 这一笔要在递归子节点之前记：diffPaths 的顺序就是差异跳转的顺序，
    // 而 unified() 把容器的 ~ 标在开括号那行、也就是子节点之前。两边都
    // 按「先容器后子节点」，两个视图的第 i 处差异才指向同一处。
    let status = 'same'
    const sameSet =
      aIds.length === bIds.length && aIds.every((id) => bMap.has(id))
    if (sameSet && aIds.join(SEP) !== bIds.join(SEP)) status = 'format'
    tally(status, path)

    const entries = []
    let hasDiff = false

    for (const id of order) {
      const ea = aMap.get(id)
      const eb = bMap.get(id)
      const key = (ea || eb).key
      const childPath = path.concat(key)

      let value
      if (ea && eb) value = diffNode(ea.value, eb.value, childPath)
      else if (eb) value = wholeSide(eb.value, 'added', childPath)
      else value = wholeSide(ea.value, 'removed', childPath)

      if (value._diff.hasDiff) hasDiff = true
      entries.push({ key, value })
    }

    return {
      t: 'object',
      entries,
      _diff: { status, hasDiff: hasDiff || status !== 'same', a: na, b: nb },
    }
  }

  function diffArray(na, nb, path) {
    const n = na.items.length
    const m = nb.items.length

    // 一级：元素是记录且能找到唯一主键 → 按主键配对
    const keyed = findKeyField(na.items, nb.items)
    let ops
    if (keyed) {
      const aMap = new Map(keyed.av.map((id, i) => [id, i]))
      const bMap = new Map(keyed.bv.map((id, i) => [id, i]))
      ops = mergeOrder(keyed.av, keyed.bv).map((id) => {
        const ai = aMap.has(id) ? aMap.get(id) : -1
        const bi = bMap.has(id) ? bMap.get(id) : -1
        if (ai >= 0 && bi >= 0) return { op: 'match', ai, bi }
        return bi >= 0 ? { op: 'add', ai: -1, bi } : { op: 'del', ai, bi: -1 }
      })
    } else if (n * m <= LCS_BUDGET) {
      // 二级：LCS 对齐
      ops = lcsAlign(na.items.map(semKey), nb.items.map(semKey))
    } else {
      // 三级：超预算，按下标比并记下来，好让界面如实告知
      degraded.push(path)
      ops = indexAlign(n, m)
    }

    const items = []
    let hasDiff = false
    for (const { op, ai, bi } of ops) {
      const childPath = path.concat(items.length)
      let value
      if (op === 'match')
        value = diffNode(na.items[ai], nb.items[bi], childPath)
      else if (op === 'add') value = wholeSide(nb.items[bi], 'added', childPath)
      else value = wholeSide(na.items[ai], 'removed', childPath)

      if (value._diff.hasDiff) hasDiff = true
      items.push(value)
    }

    tally('same', path) // 数组自身不单独判 format，顺序变化体现在元素上
    return {
      t: 'array',
      items,
      _diff: { status: 'same', hasDiff, a: na, b: nb },
    }
  }

  const tree = diffNode(a, b, [])
  return { tree, summary, diffPaths, degraded }
}

/** 两棵树是否完全一致（连写法都一样）。比跑完整 diff 便宜。 */
export function identical(a, b) {
  return serialize(a, { indent: '' }) === serialize(b, { indent: '' })
}

/* ── 统一 diff 文本 ───────────────────────────────── */

/**
 * 行首标记。用 git diff 的约定，另加一个 `~` 表示「仅写法不同」——
 * 那类差异数据其实没变，和真正的增删改混在一起会误导。
 */
const MARK = { same: ' ', added: '+', removed: '-', tilde: '~' }

const MARK_CLASS = { ' ': 'same', '+': 'add', '-': 'del', '~': 'fmt' }

/** 一个待输出的片段；cls 为 null 表示不套 token 样式的纯文本。 */
const tok = (cls, text) => ({ cls, text })

function scalarTok(n) {
  switch (n.t) {
    case 'string':
      return tok('string', quote(n.v))
    case 'number':
      return tok('number', n.raw)
    case 'bool':
      return tok('bool', n.v ? 'true' : 'false')
    default:
      return tok('null', 'null')
  }
}

/**
 * 把合并树渲染成统一 diff 的文本（单列，`-`/`+` 交错，像 git diff）。
 *
 * 注意这不是「对两份文本做行 diff」—— 那样会和差异树报的结果不一致
 * （键序变化会变成一片红绿）。这里走的是同一棵合并树，所以两个视图
 * 的差异判定完全一致，只是呈现方式不同。
 *
 * 输出不是合法的 JSON（同时含 `-` 与 `+` 行），这和 git diff 一样是预期的。
 *
 * @param {object} tree diff() 产出的合并树
 * @param {object} [opts] indent：一级缩进，默认两个空格
 * @returns {{plain: string[], html: string[], marks: string[], jumps: number[]}}
 *   plain / html / marks 三份等长，按行对应 —— plain 供复制与下载，
 *   html 供渲染，marks 供「只看差异」过滤。
 *   jumps 是每一处差异的起始行号，顺序与 diff() 的 diffPaths 一致，
 *   长度等于 summary.total，所以两个视图的「第 i / n 处」指的是同一处。
 */
export function unified(tree, opts) {
  const options = opts || {}
  const unit = options.indent === undefined ? '  ' : options.indent

  const plain = []
  const html = []
  const marks = []
  const jumps = []

  /** 记下一处差异的起始行。在 emit 之前调用。 */
  const mark1 = () => jumps.push(plain.length)

  function emit(mark, depth, parts) {
    const pad = unit.repeat(depth)
    plain.push(mark + ' ' + pad + parts.map((p) => p.text).join(''))

    const body = parts
      .map((p) =>
        p.cls
          ? `<span class="tok-${p.cls}">${escapeHtml(p.text)}</span>`
          : escapeHtml(p.text),
      )
      .join('')
    // 整行包一层块级元素，否则背景色只盖住文字而不是整行
    html.push(
      `<span class="dl dl-${MARK_CLASS[mark]}">` +
        `<span class="dl-mark">${mark === ' ' ? '&nbsp;' : mark}</span>` +
        escapeHtml(pad) +
        body +
        `</span>`,
    )
    marks.push(mark)
  }

  const kidsOf = (n) => (n.t === 'object' ? n.entries : n.items)
  const braces = (n) => (n.t === 'object' ? ['{', '}'] : ['[', ']'])

  /** 键前缀：对象成员是 `"key": `，数组成员没有前缀。 */
  const keyParts = (parent, kid) =>
    parent.t === 'object'
      ? [tok('key', quote(kid.key)), tok('punct', ':'), tok(null, ' ')]
      : []

  const childNode = (parent, kid) => (parent.t === 'object' ? kid.value : kid)

  /**
   * 渲染一棵普通节点树，整块用同一个 mark。
   * 用于整块增删，以及类型变化时分别渲染两侧。
   */
  function emitPlain(node, prefix, depth, mark, comma) {
    const tail = comma ? ',' : ''

    if (!isBranch(node)) {
      emit(mark, depth, [
        ...prefix,
        scalarTok(node),
        ...(tail ? [tok('punct', tail)] : []),
      ])
      return
    }

    const [open, close] = braces(node)
    const kids = kidsOf(node)
    if (!kids.length) {
      emit(mark, depth, [...prefix, tok('punct', open + close + tail)])
      return
    }

    emit(mark, depth, [...prefix, tok('punct', open)])
    kids.forEach((kid, i) => {
      emitPlain(
        childNode(node, kid),
        keyParts(node, kid),
        depth + 1,
        mark,
        i < kids.length - 1,
      )
    })
    emit(mark, depth, [tok('punct', close + tail)])
  }

  /**
   * 按合并树上的 _diff 分派。
   *
   * comma 是 {a, b} 两个标志而不是一个布尔值：逗号要按各自所在的那一侧算。
   * `-` 行按改动前（A）的结构，其余按改动后（B）的 —— 合并序列里的位置
   * 两侧都不等于，直接用它会出现「A 里本是最后一项却跟了个逗号」这种
   * 读起来别扭的行。
   */
  function emitDiff(node, prefix, depth, comma) {
    const d = node._diff
    const status = d ? d.status : 'same'
    const tail = comma.b ? ',' : ''

    // 整块增删：diff() 不往这类子树里递归，所以直接整块渲染
    if (status === 'added') {
      mark1()
      emitPlain(node, prefix, depth, MARK.added, comma.b)
      return
    }
    if (status === 'removed') {
      mark1()
      emitPlain(node, prefix, depth, MARK.removed, comma.a)
      return
    }

    // 值或类型变了：两侧各渲染一次，成 -/+ 一对
    if (status === 'changed') {
      mark1()
      emitPlain(d.a, prefix, depth, MARK.removed, comma.a)
      emitPlain(d.b, prefix, depth, MARK.added, comma.b)
      return
    }

    // 仅写法不同的标量：一行写清 旧 → 新，不占两行
    if (status === 'format' && !isBranch(node)) {
      mark1()
      emit(MARK.tilde, depth, [
        ...prefix,
        scalarTok(d.a),
        tok(null, ' → '),
        scalarTok(d.b),
        ...(tail ? [tok('punct', tail)] : []),
      ])
      return
    }

    if (!isBranch(node)) {
      emit(MARK.same, depth, [
        ...prefix,
        scalarTok(node),
        ...(tail ? [tok('punct', tail)] : []),
      ])
      return
    }

    // 容器。status 为 format 表示键序变了 —— 只标开括号那一行，
    // 闭括号跟着标会让人以为整块都变了
    const openMark = status === 'format' ? MARK.tilde : MARK.same
    if (status === 'format') mark1()
    const [open, close] = braces(node)
    const kids = kidsOf(node)

    if (!kids.length) {
      emit(openMark, depth, [...prefix, tok('punct', open + close + tail)])
      return
    }

    // 每个孩子在两侧各自是不是「后面还有东西」，据此决定逗号
    const n = kids.length
    const statusOf = (kid) => {
      const kd = childNode(node, kid)._diff
      return kd ? kd.status : 'same'
    }
    const inA = kids.map((k) => statusOf(k) !== 'added')
    const inB = kids.map((k) => statusOf(k) !== 'removed')
    const laterA = new Array(n).fill(false)
    const laterB = new Array(n).fill(false)
    for (let i = n - 2; i >= 0; i--) {
      laterA[i] = laterA[i + 1] || inA[i + 1]
      laterB[i] = laterB[i + 1] || inB[i + 1]
    }

    emit(openMark, depth, [...prefix, tok('punct', open)])
    kids.forEach((kid, i) => {
      emitDiff(childNode(node, kid), keyParts(node, kid), depth + 1, {
        a: laterA[i],
        b: laterB[i],
      })
    })
    emit(MARK.same, depth, [tok('punct', close + tail)])
  }

  emitDiff(tree, [], 0, { a: false, b: false })
  return { plain, html, marks, jumps }
}

/**
 * 「只看差异」用的过滤：保留有差异的行，外加上下若干行上下文。
 * 返回保留下来的行下标，调用方据此从 plain/html 里取。
 *
 * 折叠掉的段落用一个 `⋯` 占位行提示，否则跨度会看不出来。
 * @param {string[]} marks unified() 给的 marks
 * @param {number} [context] 上下各留几行，默认 3
 */
export function diffOnlyRows(marks, context) {
  const ctx = context === undefined ? 3 : context
  const keep = new Uint8Array(marks.length)

  for (let i = 0; i < marks.length; i++) {
    if (marks[i] === ' ') continue
    const from = Math.max(0, i - ctx)
    const to = Math.min(marks.length - 1, i + ctx)
    for (let j = from; j <= to; j++) keep[j] = 1
  }

  const rows = []
  let gap = false
  for (let i = 0; i < marks.length; i++) {
    if (keep[i]) {
      rows.push(i)
      gap = false
    } else if (!gap) {
      rows.push(-1) // 折叠占位
      gap = true
    }
  }
  return rows
}
