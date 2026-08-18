/**
 * YAML 解析与序列化。
 *
 * 产出的节点树与 parser.js 完全一致（object/array/string/number/bool/null），
 * 所以 tree.js、统计、JSON 序列化全都能直接复用 —— YAML 只是同一棵树的另一种
 * 读写方式，两种格式因此可以互转。
 *
 * 支持的子集（覆盖绝大多数配置文件的写法）：
 *   块映射、块序列、紧凑写法（- key: value）、任意嵌套
 *   流式集合 {a: 1} / [1, 2]，可跨行
 *   单引号 / 双引号 / 裸标量，裸标量可折行
 *   块标量 | 与 >，含 - / + 截断指示与显式缩进指示
 *   注释、多文档（--- / ...）、%YAML 等指令
 *   锚点 &a、别名 *a、合并键 <<
 *   标签 !!str / !!int / !!float / !!bool / !!null / !!map / !!seq
 *
 * 明确不支持（给清楚的报错，不猜）：
 *   显式复杂键 "? key"、用集合或别名当键、自定义标签语义
 *
 * 标量按 YAML 1.2 core schema 解析，所以 yes/no/on/off 是字符串而不是布尔；
 * 这是 1.1 与 1.2 的著名分歧点（"Norway problem"），遇到时会给一条警告。
 */
;(function (global) {
  'use strict'

  const { Node, JsonError } = global.JsonParser
  const { escapeHtml } = global.JsonFormatter

  // 与 parser.js 同一个上限，理由相同：递归下降，太深会爆栈
  const MAX_DEPTH = 1000

  /* ══ 标量类型判定（YAML 1.2 core schema）══════════════ */

  const RE_NULL = /^(?:~|null|Null|NULL)$/
  const RE_TRUE = /^(?:true|True|TRUE)$/
  const RE_FALSE = /^(?:false|False|FALSE)$/
  const RE_INT_DEC = /^[-+]?[0-9]+$/
  const RE_INT_HEX = /^[-+]?0x[0-9a-fA-F]+$/
  const RE_INT_OCT = /^[-+]?0o[0-7]+$/
  const RE_FLOAT = /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/
  const RE_INF = /^[-+]?\.(?:inf|Inf|INF)$/
  const RE_NAN = /^\.(?:nan|NaN|NAN)$/

  // YAML 1.1 的布尔写法：1.2 里它们是字符串，但配置文件里很常见
  const RE_Y11_TRUE = /^(?:y|Y|yes|Yes|YES|on|On|ON)$/
  const RE_Y11_FALSE = /^(?:n|N|no|No|NO|off|Off|OFF)$/

  const isNumberLike = (s) =>
    RE_INT_DEC.test(s) ||
    RE_INT_HEX.test(s) ||
    RE_INT_OCT.test(s) ||
    RE_FLOAT.test(s)

  /**
   * YAML 数字字面量 → 合法的 JSON 数字文本。
   * 十六进制、八进制、前导 +、.5、5. 这些 YAML 允许而 JSON 不允许的写法都要转。
   * @returns {string|null} null = 无法用 JSON 数字表示
   */
  function normalizeNumber(raw) {
    let sign = ''
    let body = raw
    if (body[0] === '+') body = body.slice(1)
    else if (body[0] === '-') {
      sign = '-'
      body = body.slice(1)
    }

    // 进制转换用 BigInt，避免 parseInt 对大整数丢精度
    if (/^0[xo]/i.test(body)) {
      try {
        return (
          sign + BigInt('0' + body[1].toLowerCase() + body.slice(2)).toString()
        )
      } catch (_) {
        return null
      }
    }

    // 先摘掉指数部分，免得 "1.e5" 之类在处理小数点时漏改
    let exp = ''
    const expAt = body.search(/[eE]/)
    if (expAt >= 0) {
      exp = 'e' + body.slice(expAt + 1).replace(/^\+/, '')
      body = body.slice(0, expAt)
    }

    if (body.startsWith('.')) body = '0' + body // .5 → 0.5
    if (body.endsWith('.')) body = body.slice(0, -1) // 5. → 5

    // JSON 不允许前导 0（但 "0" 本身和 "0.5" 里的那个 0 要留住）
    body = body.replace(/^0+(?=[0-9])/, '')
    if (body === '') body = '0'

    return sign + body + exp
  }

  /* ══ 解析器 ═══════════════════════════════════════════ */

  class YamlParser {
    constructor(text) {
      this.src = text
      this.warnings = []
      this.anchors = new Map()
      this.depth = 0
      this.warnedY11 = false
      this.lines = this.splitLines(text)
    }

    /* ── 行模型 ─────────────────────────────────────── */

    /**
     * 切成行对象。`text` 是可改写的工作副本 —— 解析映射键或序列短横线时
     * 会把已消费的前缀替换成同宽度的空格，于是剩下的内容可以统一走「块」逻辑，
     * 而列号仍然与原文对得上（报错位置因此依然准确）。
     */
    splitLines(src) {
      const lines = []
      let start = 0

      for (let i = 0; i <= src.length; i++) {
        if (i === src.length || src[i] === '\n') {
          let text = src.slice(start, i)
          if (text.endsWith('\r')) text = text.slice(0, -1)
          lines.push({ text, start, indent: 0, body: '', tabIndent: false })
          start = i + 1
        }
      }
      // 末尾换行会多切出一个空行，它不是真实的一行
      if (lines.length > 1 && src.endsWith('\n')) lines.pop()

      for (const line of lines) this.recompute(line)
      return lines
    }

    recompute(line) {
      // Tab 不能用作 YAML 缩进；先标记出来，否则后面所有列计算都会错位
      const lead = /^[ \t]*/.exec(line.text)[0]
      if (lead.indexOf('\t') >= 0 && line.text.length > lead.length) {
        line.tabIndent = true
      }
      line.indent = /^ */.exec(line.text)[0].length
      line.body = line.text.slice(line.indent)
    }

    /** 把 [from, from+len) 换成空格，用于「吃掉」已消费的前缀。 */
    blank(line, from, len) {
      line.text =
        line.text.slice(0, from) + ' '.repeat(len) + line.text.slice(from + len)
      this.recompute(line)
    }

    isBlank(line) {
      return line.body === ''
    }
    isComment(line) {
      return line.body[0] === '#'
    }
    isSkippable(line) {
      return this.isBlank(line) || this.isComment(line)
    }

    /** 文档标记（--- / ...）会终止当前的块结构。 */
    isDocMarker(line) {
      return (
        line.body === '---' ||
        line.body === '...' ||
        line.body.startsWith('--- ')
      )
    }

    /** 下一个有内容的行的下标；没有则返回 lines.length。 */
    skip(idx) {
      let i = idx
      while (i < this.lines.length && this.isSkippable(this.lines[i])) i++
      return i
    }

    /**
     * 这一行在原文里后面是否真有换行。
     * 块标量的截断规则要用到：clip 只在内容确实以换行结尾时才保留一个换行，
     * 所以文件末尾没有换行的最后一行不能凭空补一个。
     */
    lineTerminated(idx) {
      return idx < this.lines.length - 1 || this.src.endsWith('\n')
    }

    /* ── 错误与警告 ─────────────────────────────────── */

    /** @param {number} idx 行下标 @param {number} [col] 行内列偏移（0 基） */
    fail(message, idx, col) {
      const line = this.lines[idx]
      if (!line)
        throw new JsonError(message, this.src.length, this.lines.length, 1)
      const column = (col === undefined ? line.indent : col) + 1
      throw new JsonError(message, line.start + column - 1, idx + 1, column)
    }

    warn(message, idx, col) {
      const line = this.lines[idx]
      if (!line) return
      const column = (col === undefined ? line.indent : col) + 1
      this.warnings.push({
        message,
        index: line.start + column - 1,
        line: idx + 1,
        column,
      })
    }

    /* ── 顶层 ───────────────────────────────────────── */

    parse() {
      // Tab 缩进要尽早拦下：YAML 明确禁止用它做缩进
      for (let i = 0; i < this.lines.length; i++) {
        if (this.lines[i].tabIndent) {
          this.fail('YAML 不允许用 Tab 缩进，请改成空格', i, 0)
        }
      }

      let i = 0

      // 指令：%YAML、%TAG
      for (;;) {
        i = this.skip(i)
        if (i >= this.lines.length || this.lines[i].body[0] !== '%') break
        this.warn(`已忽略指令 ${this.lines[i].body.split(/\s/)[0]}`, i)
        i++
      }

      const docs = []
      const docLines = []

      for (;;) {
        i = this.skip(i)
        if (i >= this.lines.length) break

        const line = this.lines[i]

        if (line.body === '...') {
          i++
          continue
        } // 文档结束标记

        if (line.body === '---' || line.body.startsWith('--- ')) {
          if (line.body === '---') {
            const next = this.skip(i + 1)
            // 空文档：后面紧跟另一个标记，或者已经到头
            if (
              next >= this.lines.length ||
              this.lines[next].body === '---' ||
              this.lines[next].body === '...'
            ) {
              docs.push(Node.nul())
              docLines.push(i)
              i = next
              continue
            }
            i = next
          } else {
            this.blank(line, line.indent, 4) // 抹掉 "--- "
          }
        }

        docLines.push(i)
        const doc = this.parseBlockNode(i, this.lines[i].indent, -1)
        docs.push(doc.node)
        i = Math.max(doc.next, i + 1)

        // 一个文档结束后，只允许接文档标记或文件结束
        const after = this.skip(i)
        if (after < this.lines.length) {
          const body = this.lines[after].body
          if (body !== '---' && body !== '...' && !body.startsWith('--- ')) {
            this.fail('意外的内容：缩进与前面的结构不匹配', after)
          }
        }
        i = after
      }

      if (!docs.length) this.fail('输入为空', 0, 0)

      if (docs.length > 1) {
        this.warn(
          `输入含 ${docs.length} 个 YAML 文档，已合并为一个数组`,
          docLines[1],
        )
        return Node.array(docs)
      }
      return docs[0]
    }

    /* ── 块节点 ─────────────────────────────────────── */

    /**
     * @param {number} idx       起始行
     * @param {number} indent    本节点自身的缩进列
     * @param {number} parentCol 父节点的缩进列；折行与子节点必须比它更深
     */
    parseBlockNode(idx, indent, parentCol) {
      if (++this.depth > MAX_DEPTH) {
        this.depth--
        this.fail(`嵌套层数超过上限 ${MAX_DEPTH}，无法解析`, idx)
      }
      try {
        return this.parseBlockNodeInner(idx, indent, parentCol)
      } finally {
        this.depth--
      }
    }

    parseBlockNodeInner(idx, indent, parentCol) {
      const line = this.lines[idx]
      const props = this.readProps(idx)

      // 锚点 / 标签后面没内容了 —— 真正的值在下面缩进更深的行里
      if (props.consumed && (line.body === '' || this.isComment(line))) {
        const next = this.skip(idx + 1)
        if (next < this.lines.length && this.lines[next].indent > parentCol) {
          const inner = this.parseBlockNode(
            next,
            this.lines[next].indent,
            parentCol,
          )
          return {
            node: this.applyProps(inner.node, props, idx),
            next: inner.next,
          }
        }
        return { node: this.applyProps(Node.nul(), props, idx), next: idx + 1 }
      }

      const body = line.body
      const col = line.indent

      // 序列项必须先判，否则 "- a: 1" 会被误认成映射
      if (body === '-' || body.startsWith('- ')) {
        const seq = this.parseSequence(idx, indent)
        return { node: this.applyProps(seq.node, props, idx), next: seq.next }
      }

      if (body[0] === '|' || body[0] === '>') {
        const block = this.readBlockScalar(idx, parentCol)
        return {
          node: this.applyProps(block.node, props, idx),
          next: block.next,
        }
      }

      if (body[0] === '?') {
        this.fail('不支持显式复杂键（? key），请改写成普通的「键: 值」', idx)
      }

      // 流式集合既可能整体当值，也可能是某个键的值（"a: [1,2]"），
      // 所以要等 findColon 判过之后再决定
      if ((body[0] === '{' || body[0] === '[') && this.findColon(body) < 0) {
        const flow = this.parseFlow(idx, col)
        return { node: this.applyProps(flow.node, props, idx), next: flow.next }
      }

      if (this.findColon(body) >= 0) {
        const map = this.parseMapping(idx, indent)
        return { node: this.applyProps(map.node, props, idx), next: map.next }
      }

      if (body[0] === '*') {
        return { node: this.readAlias(idx, col), next: idx + 1 }
      }

      const scalar = this.readPlainScalar(idx, parentCol)
      return {
        node: this.applyProps(scalar.node, props, idx),
        next: scalar.next,
      }
    }

    /* ── 锚点 / 标签 / 别名 ─────────────────────────── */

    /** 读掉行首的 &锚点 与 !标签（可同时出现，顺序不限）。 */
    readProps(idx) {
      const line = this.lines[idx]
      const props = { anchor: null, tag: null, consumed: false }

      for (;;) {
        const body = line.body
        if (body[0] !== '&' && body[0] !== '!') break

        const token = /^\S+/.exec(body)[0]
        if (body[0] === '&') {
          if (token.length === 1) this.fail('锚点缺少名字', idx, line.indent)
          props.anchor = token.slice(1)
        } else {
          props.tag = token
        }
        props.consumed = true

        // 连同后面的空格一起抹掉，让下一轮从真正的内容开始
        this.blank(line, line.indent, /^\S+ */.exec(body)[0].length)
      }
      return props
    }

    applyProps(node, props, idx) {
      let out = node
      if (props.tag) out = this.applyTag(out, props.tag, idx)
      // 锚点在标签之后登记，别名拿到的才是最终节点
      if (props.anchor) this.anchors.set(props.anchor, out)
      return out
    }

    applyTag(node, tag, idx) {
      switch (tag) {
        case '!!str':
          return node.t === 'string' ? node : Node.string(this.plainText(node))

        case '!!int':
        case '!!float': {
          if (node.t === 'number') return node
          const text = this.plainText(node)
          // 先确认它长得像数字，否则 normalizeNumber 会把 "abc" 之类原样吐回来
          if (!isNumberLike(text)) this.fail(`${tag} 标签的值不是有效数字`, idx)
          const raw = normalizeNumber(text)
          if (raw === null) this.fail(`${tag} 标签的值不是有效数字`, idx)
          return Node.number(raw)
        }

        case '!!bool': {
          const text = this.plainText(node)
          if (RE_TRUE.test(text) || RE_Y11_TRUE.test(text))
            return Node.bool(true)
          if (RE_FALSE.test(text) || RE_Y11_FALSE.test(text))
            return Node.bool(false)
          this.fail('!!bool 标签的值不是布尔量', idx)
          return node
        }

        case '!!null':
          return Node.nul()

        case '!!map':
          if (node.t !== 'object') this.fail('!!map 标签的值不是映射', idx)
          return node

        case '!!seq':
          if (node.t !== 'array') this.fail('!!seq 标签的值不是序列', idx)
          return node

        default:
          this.warn(`已忽略无法识别的标签 ${tag}`, idx)
          return node
      }
    }

    plainText(node) {
      switch (node.t) {
        case 'string':
          return node.v
        case 'number':
          return node.raw
        case 'bool':
          return node.v ? 'true' : 'false'
        default:
          return ''
      }
    }

    readAlias(idx, col) {
      const name = /^\*(\S*)/.exec(this.lines[idx].body)[1]
      if (!name) this.fail('别名缺少名字', idx, col)
      if (!this.anchors.has(name)) {
        this.fail(`别名 *${name} 找不到对应的锚点 &${name}`, idx, col)
      }
      // 直接共享节点：锚点必须先定义后引用，所以不会成环
      return this.anchors.get(name)
    }

    /* ── 序列 ───────────────────────────────────────── */

    parseSequence(idx, indent) {
      const items = []
      let i = idx

      for (;;) {
        i = this.skip(i)
        if (i >= this.lines.length) break

        const line = this.lines[i]
        if (this.isDocMarker(line)) break
        if (line.indent < indent) break
        if (line.indent > indent) {
          this.fail(`缩进异常：序列项应对齐到第 ${indent + 1} 列`, i)
        }
        if (line.body !== '-' && !line.body.startsWith('- ')) break

        const dashCol = line.indent

        // 短横线后面只有注释时（"- # 说明"），等同于 "-"：值在后续行
        const afterDash = line.body.slice(1).trim()
        if (line.body === '-' || afterDash[0] === '#') {
          const next = this.skip(i + 1)
          if (
            next < this.lines.length &&
            !this.isDocMarker(this.lines[next]) &&
            this.lines[next].indent > dashCol
          ) {
            const inner = this.parseBlockNode(
              next,
              this.lines[next].indent,
              dashCol,
            )
            items.push(inner.node)
            i = Math.max(inner.next, i + 1)
          } else {
            items.push(Node.nul())
            i += 1
          }
          continue
        }

        // 只抹掉短横线本身（保留其后的空格，内容列不变），
        // 于是 "- key: v" 与 "- 值" 都能交给统一的块逻辑
        this.blank(line, dashCol, 1)
        const inner = this.parseBlockNode(i, line.indent, dashCol)
        items.push(inner.node)
        i = Math.max(inner.next, i + 1)
      }

      return { node: Node.array(items), next: i }
    }

    /* ── 映射 ───────────────────────────────────────── */

    parseMapping(idx, indent) {
      const entries = []
      const seen = new Map()
      // <<: 合并来的键先记着，等显式键收齐后再补 ——
      // 规范里显式键优先，与它写在第几行无关
      const merges = []
      let i = idx

      for (;;) {
        i = this.skip(i)
        if (i >= this.lines.length) break

        const line = this.lines[i]
        if (this.isDocMarker(line)) break
        if (line.indent < indent) break
        if (line.indent > indent) {
          this.fail(`缩进异常：映射的键应对齐到第 ${indent + 1} 列`, i)
        }
        if (line.body === '-' || line.body.startsWith('- ')) {
          this.fail('序列项与映射的键缩进相同，无法判断结构', i)
        }
        if (line.body[0] === '?') {
          this.fail('不支持显式复杂键（? key），请改写成普通的「键: 值」', i)
        }

        const colonAt = this.findColon(line.body)
        if (colonAt < 0) this.fail('缺少 ":"，这一行不是合法的「键: 值」', i)

        const keyCol = line.indent
        const key = this.resolveKey(line.body.slice(0, colonAt), i, keyCol)

        // 抹掉 "键:"，剩下的部分原地当作值解析
        this.blank(line, keyCol, colonAt + 1)
        const value = this.parseValueAfterKey(i, keyCol)

        if (key === '<<') {
          merges.push({ at: entries.length, node: value.node, idx: i })
        } else {
          if (seen.has(key)) {
            this.warn(
              `重复的键 "${key}"（首次出现在第 ${seen.get(key) + 1} 行）`,
              i,
              keyCol,
            )
          } else {
            seen.set(key, i)
          }
          entries.push({ key, value: value.node })
        }

        i = Math.max(value.next, i + 1)
      }

      if (merges.length) this.applyMerges(entries, merges)
      return { node: Node.object(entries), next: i }
    }

    /** 把 << 带来的键插回原位，只补显式键里没有的。 */
    applyMerges(entries, merges) {
      const explicit = new Set(entries.map((e) => e.key))
      let offset = 0

      for (const merge of merges) {
        const sources =
          merge.node.t === 'array' ? merge.node.items : [merge.node]
        const extra = []

        for (const source of sources) {
          if (!source || source.t !== 'object') {
            this.warn('合并键 << 的值不是映射，已忽略', merge.idx)
            continue
          }
          for (const entry of source.entries) {
            if (explicit.has(entry.key)) continue
            explicit.add(entry.key)
            extra.push(entry)
          }
        }
        entries.splice(merge.at + offset, 0, ...extra)
        offset += extra.length
      }
    }

    /** 键已被抹平，从同一行继续读值；值也可能在后续行。 */
    parseValueAfterKey(idx, keyCol) {
      const line = this.lines[idx]

      if (line.body !== '' && !this.isComment(line)) {
        return this.parseBlockNode(idx, line.indent, keyCol)
      }

      const next = this.skip(idx + 1)
      if (next < this.lines.length && !this.isDocMarker(this.lines[next])) {
        const cand = this.lines[next]
        // 序列允许与父键同缩进（YAML 里很常见的写法）：
        //   list:
        //   - 1
        const sameIndentSeq =
          cand.indent === keyCol &&
          (cand.body === '-' || cand.body.startsWith('- '))
        if (cand.indent > keyCol || sameIndentSeq) {
          return this.parseBlockNode(
            next,
            cand.indent,
            sameIndentSeq ? keyCol - 1 : keyCol,
          )
        }
      }
      return { node: Node.nul(), next: idx + 1 }
    }

    /** 键文本 → 字符串键。带引号的按引号规则解析，裸键去掉首尾空白。 */
    resolveKey(text, idx, col) {
      const trimmed = text.trim()
      if (trimmed === '') this.fail('映射的键不能为空', idx, col)

      if (trimmed[0] === '"' || trimmed[0] === "'") {
        const end = this.scanQuotedEnd(trimmed, 0)
        if (end < 0) this.fail('键的引号未闭合', idx, col)
        if (end !== trimmed.length)
          this.fail('键的引号之后有多余内容', idx, col + end)
        return this.readQuoted(trimmed, 0, idx, col).value
      }
      if (trimmed[0] === '*') this.fail('不支持用别名作为键', idx, col)
      if (trimmed[0] === '[' || trimmed[0] === '{') {
        this.fail('不支持用流式集合作为键', idx, col)
      }
      // 裸键统一按字符串：JSON 的键本来也只能是字符串
      return trimmed
    }

    /**
     * 找出分隔键与值的那个 ":"（其后必须是空格或行尾），
     * 跳过引号与流式集合内部。找不到返回 -1。
     */
    findColon(body) {
      if (body === '') return -1
      let depth = 0

      for (let i = 0; i < body.length; i++) {
        const ch = body[i]

        if (ch === '#' && i > 0 && body[i - 1] === ' ') return -1 // 进注释了

        if (ch === '"' || ch === "'") {
          const end = this.scanQuotedEnd(body, i)
          if (end < 0) return -1
          i = end - 1
          continue
        }
        if (ch === '[' || ch === '{') {
          depth++
          continue
        }
        if (ch === ']' || ch === '}') {
          depth--
          continue
        }

        if (
          ch === ':' &&
          depth === 0 &&
          (i + 1 === body.length || body[i + 1] === ' ')
        ) {
          return i
        }
      }
      return -1
    }

    /** 引号标量结束后的下标；未闭合返回 -1。 */
    scanQuotedEnd(text, start) {
      const quote = text[start]
      let i = start + 1

      while (i < text.length) {
        if (quote === "'") {
          if (text[i] === "'") {
            if (text[i + 1] === "'") {
              i += 2
              continue
            } // '' 是转义
            return i + 1
          }
          i++
        } else {
          if (text[i] === '\\') {
            i += 2
            continue
          }
          if (text[i] === '"') return i + 1
          i++
        }
      }
      return -1
    }

    /* ── 标量 ───────────────────────────────────────── */

    /** 解析引号标量内容，返回 {value, end}（end = 闭合引号之后的下标）。 */
    readQuoted(text, start, idx, col) {
      const quote = text[start]
      let i = start + 1
      let out = ''

      while (i < text.length) {
        const ch = text[i]

        if (quote === "'") {
          if (ch === "'") {
            if (text[i + 1] === "'") {
              out += "'"
              i += 2
              continue
            }
            return { value: out, end: i + 1 }
          }
          out += ch
          i++
          continue
        }

        if (ch === '"') return { value: out, end: i + 1 }
        if (ch !== '\\') {
          out += ch
          i++
          continue
        }

        const esc = text[i + 1]
        i += 2
        switch (esc) {
          case 'n':
            out += '\n'
            break
          case 't':
            out += '\t'
            break
          case 'r':
            out += '\r'
            break
          case 'b':
            out += '\b'
            break
          case 'f':
            out += '\f'
            break
          case 'v':
            out += '\v'
            break
          case '0':
            out += '\u0000'
            break
          case 'a':
            out += '\u0007'
            break
          case 'e':
            out += '\u001b'
            break
          case 'N':
            out += '\u0085'
            break
          case '_':
            out += '\u00a0'
            break
          case 'L':
            out += '\u2028'
            break
          case 'P':
            out += '\u2029'
            break
          case '"':
            out += '"'
            break
          case '\\':
            out += '\\'
            break
          case '/':
            out += '/'
            break
          case ' ':
            out += ' '
            break
          case 'x':
          case 'u':
          case 'U': {
            const width = esc === 'x' ? 2 : esc === 'u' ? 4 : 8
            const hex = text.substr(i, width)
            if (hex.length !== width || /[^0-9a-fA-F]/.test(hex)) {
              this.fail(
                `\\${esc} 转义需要 ${width} 位十六进制数字`,
                idx,
                col + i,
              )
            }
            out += String.fromCodePoint(parseInt(hex, 16))
            i += width
            break
          }
          case undefined:
            this.fail('转义序列不完整', idx, col + i - 2)
            break
          default:
            this.warn(
              `无法识别的转义 "\\${esc}"，已按字面量处理`,
              idx,
              col + i - 2,
            )
            out += esc
        }
      }
      return { value: out, end: -1 } // 未闭合，调用方处理
    }

    /**
     * 裸标量。后续缩进更深、且本身不像新节点的行会被折进来，
     * 行间用一个空格连接；空行折成换行。
     */
    readPlainScalar(idx, parentCol) {
      const first = this.lines[idx]
      const col = first.indent

      // 引号标量可能跨行，交给专门的逻辑
      if (first.body[0] === '"' || first.body[0] === "'") {
        return this.readQuotedScalar(idx, col)
      }

      const pieces = [this.stripComment(first.body)]
      let last = idx // 最后一个被消费掉的内容行
      let blanks = 0

      for (let i = idx + 1; i < this.lines.length; i++) {
        const line = this.lines[i]

        if (this.isBlank(line)) {
          blanks++
          continue
        }
        if (line.indent <= parentCol) break
        if (this.isComment(line)) break
        if (this.isDocMarker(line)) break

        // 折行内容不能自己是新的映射键或序列项
        if (line.body === '-' || line.body.startsWith('- ')) break
        if (this.findColon(line.body) >= 0) break

        // k 个空行折成 k 个换行；否则单个换行折成一个空格
        pieces.push(
          blanks > 0 ? '\n'.repeat(blanks) + line.body : ' ' + line.body,
        )
        blanks = 0
        last = i
      }

      const text = pieces.join('').trim()
      return { node: this.resolveScalar(text, idx, col), next: last + 1 }
    }

    /** 引号标量，可跨行；行间按折叠规则连接。 */
    readQuotedScalar(idx, col) {
      let joined = this.lines[idx].body
      let i = idx

      // 引号没闭合就继续并入下一行
      while (this.scanQuotedEnd(joined, 0) < 0) {
        i++
        if (i >= this.lines.length) this.fail('引号标量未闭合', idx, col)
        const line = this.lines[i]
        joined += this.isBlank(line) ? '\n' : ' ' + line.body
      }

      const parsed = this.readQuoted(joined, 0, idx, col)
      const tail = joined.slice(parsed.end).trim()
      if (tail !== '' && tail[0] !== '#') {
        this.fail('引号标量之后有多余内容', idx, col + parsed.end)
      }
      return { node: Node.string(parsed.value), next: i + 1 }
    }

    /** 去掉行尾注释（" #" 之后的部分）。 */
    stripComment(body) {
      for (let i = 0; i < body.length; i++) {
        const ch = body[i]
        if (ch === '"' || ch === "'") {
          const end = this.scanQuotedEnd(body, i)
          if (end < 0) break
          i = end - 1
          continue
        }
        if (ch === '#' && i > 0 && body[i - 1] === ' ')
          return body.slice(0, i).trimEnd()
      }
      return body.trimEnd()
    }

    /** 裸标量文本 → 具体类型的节点（YAML 1.2 core schema）。 */
    resolveScalar(text, idx, col) {
      if (text === '' || RE_NULL.test(text)) return Node.nul()
      if (RE_TRUE.test(text)) return Node.bool(true)
      if (RE_FALSE.test(text)) return Node.bool(false)

      if (RE_INF.test(text) || RE_NAN.test(text)) {
        this.warn(`${text} 无法用 JSON 表示，已转为 null`, idx, col)
        return Node.nul()
      }

      if (isNumberLike(text)) {
        const raw = normalizeNumber(text)
        if (raw !== null) {
          if (/^[-+]?0[0-9]/.test(text)) {
            this.warn(`${text} 有前导 0，已按十进制解析为 ${raw}`, idx, col)
          }
          return Node.number(raw)
        }
      }

      if (
        (RE_Y11_TRUE.test(text) || RE_Y11_FALSE.test(text)) &&
        !this.warnedY11
      ) {
        this.warnedY11 = true
        this.warn(
          `"${text}" 按 YAML 1.2 解析为字符串；1.1 会当成布尔值，需要布尔请写 true/false`,
          idx,
          col,
        )
      }

      return Node.string(text)
    }

    /* ── 块标量 ─────────────────────────────────────── */

    readBlockScalar(idx, parentCol) {
      const line = this.lines[idx]
      const header = this.stripComment(line.body)
      const style = header[0] // '|' 字面 / '>' 折叠

      let chomp = 'clip' // clip / strip / keep
      let explicitIndent = 0

      for (const ch of header.slice(1)) {
        if (ch === ' ') break
        else if (ch === '-') chomp = 'strip'
        else if (ch === '+') chomp = 'keep'
        else if (ch >= '1' && ch <= '9') explicitIndent = Number(ch)
        else this.fail(`块标量的头部无法识别："${header}"`, idx, line.indent)
      }

      // 收内容行；null 代表空行。缩进由第一个非空行决定（除非显式指定）
      const raw = []
      let blockIndent = explicitIndent
        ? Math.max(parentCol, 0) + explicitIndent
        : 0
      let i = idx + 1

      for (; i < this.lines.length; i++) {
        const cur = this.lines[i]

        if (this.isBlank(cur)) {
          raw.push(null)
          continue
        }
        if (cur.indent <= parentCol) break
        if (!blockIndent) blockIndent = cur.indent
        if (cur.indent < blockIndent) break

        raw.push(cur.text.slice(blockIndent))
      }

      // 末尾空行不属于内容主体，单独算，供 keep 使用；行游标要一并退回
      let trailing = 0
      while (raw.length && raw[raw.length - 1] === null) {
        raw.pop()
        trailing++
      }
      i -= trailing

      // 内容的最后一行在原文里未必有换行（文件结尾），clip/keep 都要照此判断
      const terminated = raw.length ? this.lineTerminated(i - 1) : false

      const body = raw.map((l) => (l === null ? '' : l))
      let text = style === '|' ? body.join('\n') : foldLines(body)

      if (chomp === 'keep') {
        text += '\n'.repeat(trailing + (terminated ? 1 : 0))
      } else if (chomp === 'clip' && terminated) {
        text += '\n'
      }
      // strip：什么都不加

      return { node: Node.string(text), next: i }
    }
  }

  /**
   * 折叠式（>）的换行规则：
   * 非空行之间的单个换行折成空格；
   * k 个连续空行折成 k 个换行（开头的空行同样算内容）；
   * 缩进更深的行前后保留换行，不折叠。
   */
  function foldLines(body) {
    if (!body.length) return ''
    const deeper = (s) => s !== '' && /^[ \t]/.test(s)

    let out = ''
    let prev = null // 上一个非空行；null 表示还没遇到内容

    for (let i = 0; i < body.length; i++) {
      const cur = body[i]

      if (cur === '') {
        out += '\n'
        continue
      } // 空行本身就是一个换行

      if (prev === null) {
        out += cur // 第一行内容（前面的空行已经加过换行了）
      } else if (body[i - 1] === '') {
        out += cur // 紧跟空行，换行已计过
      } else {
        out += (deeper(cur) || deeper(prev) ? '\n' : ' ') + cur
      }
      prev = cur
    }
    return out
  }

  /* ══ 流式集合 ═════════════════════════════════════════ */

  /**
   * 把 {..} / [..] 的内容收集成一行文本，可跨行。
   * 为了让报错还能指回原文，拼接时同步记录每个字符的 (行, 列)。
   */
  function collectFlow(parser, idx, col) {
    const chars = []
    const map = [] // map[k] = {idx, col}
    const push = (ch, at, c) => {
      chars.push(ch)
      map.push({ idx: at, col: c })
    }
    let depth = 0
    let closed = false
    let i = idx

    for (; i < parser.lines.length; i++) {
      const line = parser.lines[i]
      const text = line.text

      for (let c = i === idx ? col : line.indent; c < text.length; c++) {
        const ch = text[c]

        if (ch === '"' || ch === "'") {
          const end = parser.scanQuotedEnd(text, c)
          if (end < 0) parser.fail('流式集合里的引号未闭合', i, c)
          for (let k = c; k < end; k++) push(text[k], i, k)
          c = end - 1
          continue
        }
        // 行尾注释：本行剩下的内容跳过，但跨行分隔符仍要补
        if (ch === '#' && chars.length && /\s/.test(chars[chars.length - 1]))
          break

        push(ch, i, c)

        if (ch === '[' || ch === '{') depth++
        else if (ch === ']' || ch === '}') {
          depth--
          if (depth === 0) {
            closed = true
            break
          }
        }
      }

      if (closed) break
      push(' ', i, text.length) // 跨行处补一个空格当分隔
    }

    if (!closed) parser.fail('流式集合未闭合，缺少 "}" 或 "]"', idx, col)
    return { text: chars.join(''), map, end: map[map.length - 1] }
  }

  /** 在拼好的单行文本上做递归下降；报错时用 map 换算回原始行列。 */
  class FlowReader {
    constructor(parser, text, map) {
      this.p = parser
      this.text = text
      this.map = map
      this.pos = 0
      this.depth = 0
    }

    fail(message, at) {
      const k = Math.min(at === undefined ? this.pos : at, this.map.length - 1)
      const pos = this.map[k]
      this.p.fail(message, pos.idx, pos.col)
    }

    skipWs() {
      while (this.pos < this.text.length && /\s/.test(this.text[this.pos]))
        this.pos++
    }

    parse() {
      const node = this.parseValue()
      this.skipWs()
      if (this.pos < this.text.length) this.fail('流式集合里有多余内容')
      return node
    }

    parseValue() {
      this.skipWs()
      const ch = this.text[this.pos]
      if (ch === undefined) this.fail('流式集合的内容意外结束')

      if (ch === '"' || ch === "'") return this.parseQuoted()

      if (ch === '{' || ch === '[') {
        if (++this.depth > MAX_DEPTH) {
          this.depth--
          this.fail(`嵌套层数超过上限 ${MAX_DEPTH}，无法解析`)
        }
        const node = ch === '{' ? this.parseMap() : this.parseSeq()
        this.depth--
        return node
      }

      if (ch === '*') {
        // 别名读到分隔符为止：["*a,*b"] 里第一个别名只到逗号
        const name = /^\*([^\s,\]}]*)/.exec(this.text.slice(this.pos))[1]
        if (!name || !this.p.anchors.has(name)) {
          this.fail(`别名 *${name} 找不到对应的锚点 &${name}`)
        }
        this.pos += 1 + name.length
        return this.p.anchors.get(name)
      }

      return this.parseScalar()
    }

    parseMap() {
      this.pos++ // 吃掉 '{'
      const entries = []
      const seen = new Set()

      this.skipWs()
      if (this.text[this.pos] === '}') {
        this.pos++
        return Node.object(entries)
      }

      for (;;) {
        this.skipWs()
        if (this.text[this.pos] === '}') {
          this.pos++
          break
        } // 容忍尾随逗号

        const keyAt = this.pos
        const key = this.p.plainText(this.parseKey())

        this.skipWs()
        // 流式映射里可以只写键不写值：{a: 1, b} 的 b 是一个值为 null 的键
        if (this.text[this.pos] === ',' || this.text[this.pos] === '}') {
          if (seen.has(key)) {
            const pos = this.map[keyAt]
            this.p.warn(`重复的键 "${key}"`, pos.idx, pos.col)
          }
          seen.add(key)
          entries.push({ key, value: Node.nul() })

          if (this.text[this.pos] === ',') {
            this.pos++
            continue
          }
          this.pos++ // '}'
          break
        }

        if (this.text[this.pos] !== ':') this.fail(`键 "${key}" 之后缺少 ":"`)
        this.pos++

        if (seen.has(key)) {
          const pos = this.map[keyAt]
          this.p.warn(`重复的键 "${key}"`, pos.idx, pos.col)
        }
        seen.add(key)
        entries.push({ key, value: this.parseValue() })

        this.skipWs()
        const ch = this.text[this.pos]
        if (ch === ',') {
          this.pos++
          continue
        }
        if (ch === '}') {
          this.pos++
          break
        }
        this.fail(
          ch === undefined
            ? '流式映射未闭合'
            : `期望 "," 或 "}"，实际是 "${ch}"`,
        )
      }
      return Node.object(entries)
    }

    parseSeq() {
      this.pos++ // 吃掉 '['
      const items = []

      this.skipWs()
      if (this.text[this.pos] === ']') {
        this.pos++
        return Node.array(items)
      }

      for (;;) {
        this.skipWs()
        if (this.text[this.pos] === ']') {
          this.pos++
          break
        } // 容忍尾随逗号

        items.push(this.parseValue())

        this.skipWs()
        const ch = this.text[this.pos]
        if (ch === ',') {
          this.pos++
          continue
        }
        if (ch === ']') {
          this.pos++
          break
        }
        this.fail(
          ch === undefined
            ? '流式序列未闭合'
            : `期望 "," 或 "]"，实际是 "${ch}"`,
        )
      }
      return Node.array(items)
    }

    parseKey() {
      this.skipWs()
      const ch = this.text[this.pos]
      if (ch === '"' || ch === "'") return this.parseQuoted()
      if (ch === '[' || ch === '{') this.fail('不支持用流式集合作为映射的键')
      if (ch === '*') this.fail('不支持用别名作为映射的键')
      return this.parseScalar()
    }

    parseQuoted() {
      const start = this.pos
      const end = this.p.scanQuotedEnd(this.text, start)
      if (end < 0) this.fail('引号未闭合')

      const pos = this.map[start]
      const parsed = this.p.readQuoted(
        this.text.slice(start, end),
        0,
        pos.idx,
        pos.col,
      )
      this.pos = end
      return Node.string(parsed.value)
    }

    /** 流式裸标量：读到 , } ] 或作为分隔符的 ":" 为止。 */
    parseScalar() {
      const start = this.pos

      while (this.pos < this.text.length) {
        const ch = this.text[this.pos]
        if (ch === ',' || ch === '}' || ch === ']') break
        if (
          ch === ':' &&
          (this.pos + 1 >= this.text.length ||
            /[\s,}\]]/.test(this.text[this.pos + 1]))
        )
          break
        this.pos++
      }

      const text = this.text.slice(start, this.pos).trim()
      if (text === '') return Node.nul()
      const pos = this.map[start]
      return this.p.resolveScalar(text, pos.idx, pos.col)
    }
  }

  // 挂在原型上，绕开 YamlParser 与 FlowReader 相互引用的定义顺序问题
  YamlParser.prototype.parseFlow = function (idx, col) {
    const collected = collectFlow(this, idx, col)
    const node = new FlowReader(this, collected.text, collected.map).parse()

    // 闭合括号之后不允许再有内容
    const end = collected.end
    const tail = this.lines[end.idx].text.slice(end.col + 1).trim()
    if (tail !== '' && tail[0] !== '#') {
      this.fail('流式集合之后有多余内容', end.idx, end.col + 1)
    }
    return { node, next: end.idx + 1 }
  }

  /* ══ 序列化：节点树 → YAML ════════════════════════════ */

  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: 'base',
  })

  const orderedEntries = (entries, sortKeys) =>
    sortKeys
      ? entries.slice().sort((a, b) => collator.compare(a.key, b.key))
      : entries

  // 裸标量不能以这些字符开头（会被当成结构指示符）
  const LEADING_UNSAFE = /^[-?:,[\]{}#&*!|>'"%@`]/
  const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

  /**
   * 这个字符串能不能不加引号直接写。
   * @param {boolean} inFlow 流式上下文里 , [ ] { } : 都是分隔符，判定要更严
   * @param {boolean} isKey  作为键时，任何 ":" 都加引号 —— "c:d: v" 虽然多数
   *                         解析器能读，但太容易歧义，不值得省这两个引号
   */
  function plainSafe(str, inFlow, isKey) {
    if (str === '') return false
    if (LEADING_UNSAFE.test(str)) return false
    if (/^\s|\s$/.test(str)) return false // 首尾空白会被吃掉
    if (CONTROL_CHARS.test(str)) return false
    if (str.indexOf(': ') >= 0 || str.endsWith(':')) return false
    if (str.indexOf(' #') >= 0) return false
    if (inFlow && /[,[\]{}:]/.test(str)) return false
    if (isKey && str.indexOf(':') >= 0) return false

    // 别让字符串重新读回来时变成别的类型
    if (RE_NULL.test(str) || RE_TRUE.test(str) || RE_FALSE.test(str))
      return false
    if (RE_INF.test(str) || RE_NAN.test(str)) return false
    if (isNumberLike(str)) return false
    // yes/no/on/off 在 YAML 1.1 解析器里会变布尔，加引号更保险
    if (RE_Y11_TRUE.test(str) || RE_Y11_FALSE.test(str)) return false

    return true
  }

  const DQ_ESCAPES = {
    '\\': '\\\\',
    '"': '\\"',
    '\n': '\\n',
    '\r': '\\r',
    '\t': '\\t',
    '\b': '\\b',
    '\f': '\\f',
    '\v': '\\v',
    '\u0000': '\\0',
    '\u001b': '\\e',
  }
  const DQ_NEEDS_ESCAPE = /[\\"\u0000-\u001f\u007f-\u009f\u2028\u2029]/g

  const doubleQuote = (str) =>
    '"' +
    str.replace(
      DQ_NEEDS_ESCAPE,
      (ch) =>
        DQ_ESCAPES[ch] ||
        '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
    ) +
    '"'

  const quoteYaml = (str, inFlow, isKey) =>
    plainSafe(str, inFlow, isKey) ? str : doubleQuote(str)

  // 除 \n 之外的控制字符没法出现在块标量里
  const BLOCK_UNSAFE = /[\u0000-\t\u000b-\u001f\u007f-\u009f\u2028\u2029]/

  /** 多行字符串适合写成块标量吗（比挤成一行 \n 好读得多）。 */
  function blockScalarOk(str) {
    if (str.indexOf('\n') < 0) return false
    if (BLOCK_UNSAFE.test(str)) return false

    const lines = str.replace(/\n+$/, '').split('\n')
    if (!lines.length || lines[0] === '') return false // 首行为空会有歧义
    if (/^\s/.test(lines[0])) return false // 首行缩进会被当成缩进指示
    if (lines.some((l) => /\s$/.test(l))) return false // 行尾空白在块标量里会丢
    return true
  }

  /**
   * @param {object} node 节点树
   * @param {object} [opts]
   *   indent   {number}  每层缩进空格数，默认 2（YAML 不能用 Tab，且会夹到 ≥1）
   *   sortKeys {boolean} 递归排序对象的键
   *   html     {boolean} 输出带 <span class="tok-*"> 的高亮 HTML
   *   flow     {boolean} 全写成单行流式 —— YAML 版的「压缩」
   */
  function serialize(node, opts) {
    const options = opts || {}
    // YAML 靠缩进表达结构，0 会让嵌套无法解析，所以至少 1
    const step = ' '.repeat(
      Math.max(1, options.indent === undefined ? 2 : options.indent),
    )
    const sortKeys = !!options.sortKeys
    const html = !!options.html

    const tok = html
      ? (cls, text) => `<span class="tok-${cls}">${escapeHtml(text)}</span>`
      : (cls, text) => text
    const punct = html
      ? (text) => `<span class="tok-punct">${escapeHtml(text)}</span>`
      : (text) => text

    const isScalar = (n) => n.t !== 'object' && n.t !== 'array'
    const isEmpty = (n) =>
      (n.t === 'object' && !n.entries.length) ||
      (n.t === 'array' && !n.items.length)
    const emptyMark = (n) => punct(n.t === 'object' ? '{}' : '[]')

    const scalar = (n, inFlow) => {
      switch (n.t) {
        case 'string':
          return tok('string', quoteYaml(n.v, inFlow))
        case 'number':
          return tok('number', n.raw)
        case 'bool':
          return tok('bool', n.v ? 'true' : 'false')
        default:
          return tok('null', 'null')
      }
    }

    /* ── 流式（单行）───────────────────────────────── */

    function flow(n) {
      if (n.t === 'object') {
        const entries = orderedEntries(n.entries, sortKeys)
        if (!entries.length) return punct('{}')
        return (
          punct('{') +
          entries
            .map(
              (e) =>
                tok('key', quoteYaml(e.key, true, true)) +
                punct(':') +
                ' ' +
                flow(e.value),
            )
            .join(punct(',') + ' ') +
          punct('}')
        )
      }
      if (n.t === 'array') {
        if (!n.items.length) return punct('[]')
        return (
          punct('[') + n.items.map(flow).join(punct(',') + ' ') + punct(']')
        )
      }
      return scalar(n, true)
    }

    if (options.flow) return flow(node)

    /* ── 块式 ─────────────────────────────────────── */

    const lines = []

    /** 多行字符串写成 | 块标量，截断指示按结尾换行数选。 */
    function emitBlock(text, ind, head) {
      const trailing = /\n*$/.exec(text)[0].length
      const marker = trailing === 0 ? '|-' : trailing === 1 ? '|' : '|+'
      // clip(|) 会补一个换行，keep(|+) 原样保留，所以后者要留 trailing-1 个空行
      const body =
        trailing === 0
          ? text
          : text.slice(0, -trailing) + '\n'.repeat(trailing - 1)

      lines.push(head + punct(marker))
      for (const line of body.split('\n')) {
        lines.push(line === '' ? '' : ind + tok('string', line))
      }
    }

    /** 标量与空集合作为「键: 值」或「- 值」的值时写在同一行。 */
    function emitInline(n, ind, head) {
      if (n.t === 'string' && blockScalarOk(n.v)) emitBlock(n.v, ind, head)
      else lines.push(head + (isEmpty(n) ? emptyMark(n) : scalar(n, false)))
    }

    /**
     * @param {string} ind    本节点后续行的缩进
     * @param {string} prefix 拼在第一行前的内容（用于 "- " 紧凑写法）
     */
    function emit(n, ind, prefix) {
      if (isScalar(n)) {
        emitInline(n, ind, prefix)
        return
      }
      if (isEmpty(n)) {
        lines.push(prefix + emptyMark(n))
        return
      }

      if (n.t === 'object') {
        orderedEntries(n.entries, sortKeys).forEach((entry, i) => {
          const head =
            (i === 0 ? prefix : ind) +
            tok('key', quoteYaml(entry.key, false, true)) +
            punct(':')

          if (isScalar(entry.value) || isEmpty(entry.value)) {
            emitInline(entry.value, ind + step, head + ' ')
          } else {
            lines.push(head)
            emit(entry.value, ind + step, ind + step)
          }
        })
        return
      }

      n.items.forEach((item, i) => {
        const head = (i === 0 ? prefix : ind) + punct('-') + ' '
        if (isScalar(item) || isEmpty(item)) {
          emitInline(item, ind + '  ', head)
        } else {
          // 子节点要对齐到 "- " 之后，所以这里固定加两格
          emit(item, ind + '  ', head)
        }
      })
    }

    emit(node, '', '')
    return lines.join('\n')
  }

  /**
   * @param {string} text YAML 文本
   * @returns {{value: object, warnings: Array}} 与 JsonParser.parse 同形
   * @throws {JsonError}
   */
  function parse(text) {
    const parser = new YamlParser(text)
    const value = parser.parse()
    return { value, warnings: parser.warnings }
  }

  global.YamlFormat = {
    parse,
    serialize,
    normalizeNumber,
    plainSafe,
    blockScalarOk,
  }
})(window)
