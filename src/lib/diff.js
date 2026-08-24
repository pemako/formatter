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
 * 多挂一个 _diff。
 */
import { serialize } from './formatter.js'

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
        return e.key + ' #' + n
      })
    }
    const aIds = idsOf(na.entries)
    const bIds = idsOf(nb.entries)
    const aMap = new Map(aIds.map((id, i) => [id, na.entries[i]]))
    const bMap = new Map(bIds.map((id, i) => [id, nb.entries[i]]))

    const order = mergeOrder(aIds, bIds)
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

    // 键集合相同但顺序不同 —— 语义没变，只是写法不同
    let status = 'same'
    const sameSet =
      aIds.length === bIds.length && aIds.every((id) => bMap.has(id))
    if (sameSet && aIds.join('') !== bIds.join('')) status = 'format'
    tally(status, path)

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
