/**
 * 把解析出来的节点树序列化回文本。
 *
 * 所有输出都从节点树生成而非 JSON.stringify，这样：
 *   - 数字保留原始字面量（大整数、1e400 不失真）；
 *   - 重复键得以保留；
 *   - 文本视图的语法高亮与纯文本输出走同一套遍历逻辑，不会出现两者不一致。
 */
;(function (global) {
  'use strict'

  /* ── 字符串转义 ───────────────────────────────────── */

  const ESCAPES = {
    '"': '\\"',
    '\\': '\\\\',
    '\b': '\\b',
    '\f': '\\f',
    '\n': '\\n',
    '\r': '\\r',
    '\t': '\\t',
  }

  // 需要转义的字符：控制字符、双引号、反斜杠，以及 U+2028/2029
  // （后两者在 JSON 里合法，但嵌入 JS 时会被当作换行，一并转义更安全）
  const NEEDS_ESCAPE = /[\\"\u0000-\u001f\u2028\u2029]/g

  function quote(str) {
    return (
      '"' +
      str.replace(
        NEEDS_ESCAPE,
        (ch) =>
          ESCAPES[ch] || '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
      ) +
      '"'
    )
  }

  const escapeHtml = (str) =>
    str.replace(/[&<>]/g, (ch) =>
      ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : '&gt;',
    )

  /* ── 键排序 ───────────────────────────────────────── */

  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: 'base',
  })

  function orderedEntries(entries, sortKeys) {
    if (!sortKeys) return entries
    return entries.slice().sort((a, b) => collator.compare(a.key, b.key))
  }

  /* ── 序列化 ───────────────────────────────────────── */

  /**
   * @param {object} node   解析得到的节点
   * @param {object} [opts]
   *   indent   {string} 一级缩进，'' 表示压缩为单行
   *   sortKeys {boolean}
   *   html     {boolean} 输出带 <span> 的高亮 HTML（已转义）
   */
  function serialize(node, opts) {
    const options = opts || {}
    const indent = options.indent === undefined ? '  ' : options.indent
    const sortKeys = !!options.sortKeys
    const html = !!options.html
    const pretty = indent !== ''

    const out = []
    // 高亮时套 span，压缩/纯文本时直接输出，避免为每个 token 付一次函数调用
    const tok = html
      ? (cls, text) => `<span class="tok-${cls}">${escapeHtml(text)}</span>`
      : (cls, text) => text
    const punct = html
      ? (text) => `<span class="tok-punct">${text}</span>`
      : (text) => text

    function write(node, depth) {
      switch (node.t) {
        case 'object': {
          const entries = orderedEntries(node.entries, sortKeys)
          if (entries.length === 0) {
            out.push(punct('{}'))
            return
          }

          const pad = pretty ? '\n' + indent.repeat(depth + 1) : ''
          const padEnd = pretty ? '\n' + indent.repeat(depth) : ''

          out.push(punct('{'))
          entries.forEach((entry, i) => {
            if (i > 0) out.push(punct(','))
            out.push(
              pad,
              tok('key', quote(entry.key)),
              punct(':'),
              pretty ? ' ' : '',
            )
            write(entry.value, depth + 1)
          })
          out.push(padEnd, punct('}'))
          return
        }

        case 'array': {
          const items = node.items
          if (items.length === 0) {
            out.push(punct('[]'))
            return
          }

          const pad = pretty ? '\n' + indent.repeat(depth + 1) : ''
          const padEnd = pretty ? '\n' + indent.repeat(depth) : ''

          out.push(punct('['))
          items.forEach((item, i) => {
            if (i > 0) out.push(punct(','))
            out.push(pad)
            write(item, depth + 1)
          })
          out.push(padEnd, punct(']'))
          return
        }

        case 'string':
          out.push(tok('string', quote(node.v)))
          return
        case 'number':
          out.push(tok('number', node.raw))
          return
        case 'bool':
          out.push(tok('bool', node.v ? 'true' : 'false'))
          return
        case 'null':
          out.push(tok('null', 'null'))
          return
      }
    }

    write(node, 0)
    return out.join('')
  }

  /* ── 统计 ─────────────────────────────────────────── */

  /** 遍历节点树，统计规模；用于状态栏。 */
  function stats(node) {
    const s = {
      objects: 0,
      arrays: 0,
      strings: 0,
      numbers: 0,
      booleans: 0,
      nulls: 0,
      keys: 0,
      depth: 0,
    }

    // 显式栈，避免深层嵌套时递归爆栈
    const stack = [{ node, depth: 1 }]
    while (stack.length) {
      const { node: n, depth } = stack.pop()
      if (depth > s.depth) s.depth = depth

      switch (n.t) {
        case 'object':
          s.objects++
          s.keys += n.entries.length
          for (const e of n.entries)
            stack.push({ node: e.value, depth: depth + 1 })
          break
        case 'array':
          s.arrays++
          for (const item of n.items)
            stack.push({ node: item, depth: depth + 1 })
          break
        case 'string':
          s.strings++
          break
        case 'number':
          s.numbers++
          break
        case 'bool':
          s.booleans++
          break
        case 'null':
          s.nulls++
          break
      }
    }
    return s
  }

  global.JsonFormatter = { serialize, stats, quote, escapeHtml }
})(window)
