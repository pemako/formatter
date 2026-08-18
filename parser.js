/**
 * 手写 JSON 解析器。
 *
 * 相比 JSON.parse 多做三件事：
 *   1. 报错时给出精确的 行 / 列 / 字符偏移，便于在编辑器里定位；
 *   2. 保留数字的原始字面量，避免 1e400 或 20 位整数被 JS 双精度改写；
 *   3. lenient 模式容忍单引号、尾随逗号、注释、未加引号的键等常见手写错误，
 *      用于「修复」功能。
 *
 * 解析结果是一棵显式节点树，对象用有序的 entries 数组表示，
 * 因此重复键不会被静默丢弃（校验时会作为警告报出）。
 */
;(function (global) {
  'use strict'

  /* ── 错误类型 ─────────────────────────────────────── */

  class JsonError extends Error {
    constructor(message, index, line, column) {
      super(message)
      this.name = 'JsonError'
      this.index = index
      this.line = line
      this.column = column
    }
  }

  /* ── 节点构造 ─────────────────────────────────────── */

  const Node = {
    object: (entries) => ({ t: 'object', entries }),
    array: (items) => ({ t: 'array', items }),
    string: (v) => ({ t: 'string', v }),
    number: (raw) => ({ t: 'number', raw }),
    bool: (v) => ({ t: 'bool', v }),
    nul: () => ({ t: 'null' }),
  }

  /* ── 解析器 ───────────────────────────────────────── */

  const WHITESPACE = new Set([' ', '\t', '\n', '\r'])

  // JSON5 风格的标识符起始字符，仅 lenient 模式下用于未加引号的键
  const isIdentStart = (ch) => /[A-Za-z_$]/.test(ch)
  const isIdentPart = (ch) => /[A-Za-z0-9_$]/.test(ch)

  // 解析是递归下降的，太深会爆栈。真实 JSON 极少超过几十层，
  // 这里设一个远低于各浏览器栈上限（实测 Safari 最紧）的值，
  // 好处是超限时能给出一条正常的错误信息而不是 RangeError。
  const MAX_DEPTH = 1000

  class Parser {
    constructor(text, options) {
      this.src = text
      this.pos = 0
      this.depth = 0
      this.lenient = !!(options && options.lenient)
      this.warnings = []
      // 每行起始偏移，用于把 index 换算成 行/列
      this.lineStarts = [0]
      for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 10) this.lineStarts.push(i + 1)
      }
    }

    /* -- 位置换算 -- */

    locate(index) {
      let lo = 0,
        hi = this.lineStarts.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (this.lineStarts[mid] <= index) lo = mid
        else hi = mid - 1
      }
      return { line: lo + 1, column: index - this.lineStarts[lo] + 1 }
    }

    fail(message, index) {
      const at = index === undefined ? this.pos : index
      const { line, column } = this.locate(Math.min(at, this.src.length))
      throw new JsonError(message, at, line, column)
    }

    warn(message, index) {
      const { line, column } = this.locate(Math.min(index, this.src.length))
      this.warnings.push({ message, index, line, column })
    }

    /* -- 基础读取 -- */

    get eof() {
      return this.pos >= this.src.length
    }
    peek(offset) {
      return this.src[this.pos + (offset || 0)]
    }

    /** 跳过空白；lenient 模式下同时跳过行注释与块注释。 */
    skipBlank() {
      for (;;) {
        while (!this.eof && WHITESPACE.has(this.src[this.pos])) this.pos++

        if (this.peek() !== '/') return

        const next = this.peek(1)
        if (next !== '/' && next !== '*') {
          if (!this.lenient) return // 严格模式下留给调用者报「意外字符」
          return
        }
        if (!this.lenient) return

        const start = this.pos
        if (next === '/') {
          while (!this.eof && this.src[this.pos] !== '\n') this.pos++
        } else {
          this.pos += 2
          const end = this.src.indexOf('*/', this.pos)
          if (end === -1) this.fail('注释未闭合', start)
          this.pos = end + 2
        }
        this.warn('已移除注释', start)
      }
    }

    /* -- 顶层入口 -- */

    parse() {
      this.skipBlank()
      if (this.eof) this.fail('输入为空')

      const value = this.parseValue()

      this.skipBlank()
      if (!this.eof) {
        this.fail(`JSON 结束后存在多余内容 "${this.src[this.pos]}"`)
      }
      return value
    }

    parseValue() {
      this.skipBlank()
      if (this.eof) this.fail('内容意外结束，缺少值')

      const ch = this.src[this.pos]

      // 对象/数组会递归回 parseValue，所以在这里统一计深度并在返回后回退
      if (ch === '{' || ch === '[') {
        if (++this.depth > MAX_DEPTH) {
          this.fail(`嵌套层数超过上限 ${MAX_DEPTH}，无法解析`)
        }
        const node = ch === '{' ? this.parseObject() : this.parseArray()
        this.depth--
        return node
      }

      switch (ch) {
        case '"':
          return Node.string(this.parseString())
        case "'":
          if (!this.lenient) {
            this.fail('JSON 字符串必须使用双引号，不能用单引号')
          }
          this.warn('单引号已改为双引号', this.pos)
          return Node.string(this.parseString())
      }

      if (ch === '-' || ch === '+' || (ch >= '0' && ch <= '9') || ch === '.') {
        return this.parseNumber()
      }

      // 字面量与 lenient 模式下的 NaN / Infinity / undefined
      const word = this.readWord()
      switch (word) {
        case 'true':
          return Node.bool(true)
        case 'false':
          return Node.bool(false)
        case 'null':
          return Node.nul()
      }

      if (this.lenient) {
        const start = this.pos - word.length
        switch (word) {
          case 'NaN':
          case 'Infinity':
          case '-Infinity':
          case 'undefined':
            this.warn(`${word} 不是合法 JSON，已替换为 null`, start)
            return Node.nul()
          case 'True':
          case 'TRUE':
            this.warn(`${word} 已改为 true`, start)
            return Node.bool(true)
          case 'False':
          case 'FALSE':
            this.warn(`${word} 已改为 false`, start)
            return Node.bool(false)
          case 'None':
          case 'Null':
          case 'NULL':
            this.warn(`${word} 已改为 null`, start)
            return Node.nul()
        }
      }

      if (word) {
        this.fail(`无法识别的字面量 "${word}"`, this.pos - word.length)
      }
      this.fail(`意外的字符 "${ch}"`)
    }

    readWord() {
      const start = this.pos
      if (this.peek() === '-') this.pos++ // -Infinity
      while (!this.eof && /[A-Za-z]/.test(this.src[this.pos])) this.pos++
      return this.src.slice(start, this.pos)
    }

    /* -- 对象 -- */

    parseObject() {
      const open = this.pos
      this.pos++ // 吃掉 '{'
      const entries = []
      const seen = new Map()

      this.skipBlank()
      if (this.peek() === '}') {
        this.pos++
        return Node.object(entries)
      }

      for (;;) {
        this.skipBlank()

        if (this.eof)
          this.fail(
            `对象未闭合，缺少 "}"（从第 ${this.locate(open).line} 行开始）`,
            open,
          )

        // 尾随逗号：{"a":1,}
        if (this.peek() === '}') {
          if (!this.lenient) this.fail('对象中存在尾随逗号')
          this.warn('已删除对象的尾随逗号', this.pos)
          this.pos++
          return Node.object(entries)
        }

        const keyStart = this.pos
        const key = this.parseKey()

        if (seen.has(key)) {
          this.warn(
            `重复的键 "${key}"（首次出现在第 ${this.locate(seen.get(key)).line} 行）`,
            keyStart,
          )
        } else {
          seen.set(key, keyStart)
        }

        this.skipBlank()
        if (this.peek() !== ':') {
          this.fail(`键 "${key}" 之后缺少 ":"`)
        }
        this.pos++

        entries.push({ key, value: this.parseValue() })

        this.skipBlank()
        const ch = this.peek()

        if (ch === ',') {
          this.pos++
          continue
        }
        if (ch === '}') {
          this.pos++
          return Node.object(entries)
        }

        if (this.eof)
          this.fail(
            `对象未闭合，缺少 "}"（从第 ${this.locate(open).line} 行开始）`,
            open,
          )

        // 缺少逗号：{"a":1 "b":2}
        if (this.lenient && (ch === '"' || ch === "'" || isIdentStart(ch))) {
          this.warn('已补上缺失的逗号', this.pos)
          continue
        }
        this.fail(`对象成员之后需要 "," 或 "}"，实际是 "${ch}"`)
      }
    }

    parseKey() {
      const ch = this.peek()

      if (ch === '"') return this.parseString()

      if (ch === "'") {
        if (!this.lenient) this.fail('对象的键必须使用双引号')
        this.warn('键的单引号已改为双引号', this.pos)
        return this.parseString()
      }

      if (this.lenient && ch !== undefined && isIdentStart(ch)) {
        const start = this.pos
        while (!this.eof && isIdentPart(this.src[this.pos])) this.pos++
        this.warn('已为未加引号的键补上引号', start)
        return this.src.slice(start, this.pos)
      }

      this.fail(
        ch === undefined
          ? '内容意外结束，缺少对象的键'
          : `对象的键必须是字符串，实际是 "${ch}"`,
      )
    }

    /* -- 数组 -- */

    parseArray() {
      const open = this.pos
      this.pos++ // 吃掉 '['
      const items = []

      this.skipBlank()
      if (this.peek() === ']') {
        this.pos++
        return Node.array(items)
      }

      for (;;) {
        this.skipBlank()

        if (this.eof)
          this.fail(
            `数组未闭合，缺少 "]"（从第 ${this.locate(open).line} 行开始）`,
            open,
          )

        if (this.peek() === ']') {
          if (!this.lenient) this.fail('数组中存在尾随逗号')
          this.warn('已删除数组的尾随逗号', this.pos)
          this.pos++
          return Node.array(items)
        }

        items.push(this.parseValue())

        this.skipBlank()
        const ch = this.peek()

        if (ch === ',') {
          this.pos++
          continue
        }
        if (ch === ']') {
          this.pos++
          return Node.array(items)
        }

        if (this.eof)
          this.fail(
            `数组未闭合，缺少 "]"（从第 ${this.locate(open).line} 行开始）`,
            open,
          )

        this.fail(`数组元素之后需要 "," 或 "]"，实际是 "${ch}"`)
      }
    }

    /* -- 字符串 -- */

    parseString() {
      const quote = this.src[this.pos] // '"' 或 "'"
      const open = this.pos
      this.pos++

      let out = ''
      let chunkStart = this.pos

      for (;;) {
        if (this.eof) {
          this.fail(
            `字符串未闭合，缺少结束引号（从第 ${this.locate(open).line} 行开始）`,
            open,
          )
        }

        const ch = this.src[this.pos]

        if (ch === quote) {
          out += this.src.slice(chunkStart, this.pos)
          this.pos++
          return out
        }

        if (ch === '\n') {
          if (!this.lenient) {
            this.fail('字符串中不能出现换行，请使用 \\n', this.pos)
          }
          out += this.src.slice(chunkStart, this.pos) + '\n'
          this.warn('字符串中的换行已转义为 \\n', this.pos)
          this.pos++
          chunkStart = this.pos
          continue
        }

        const code = this.src.charCodeAt(this.pos)
        if (code < 0x20) {
          if (!this.lenient) {
            this.fail(
              `字符串中存在未转义的控制字符 U+${code.toString(16).toUpperCase().padStart(4, '0')}`,
              this.pos,
            )
          }
          out += this.src.slice(chunkStart, this.pos)
          this.pos++
          chunkStart = this.pos
          continue
        }

        if (ch !== '\\') {
          this.pos++
          continue
        }

        // 转义序列
        out += this.src.slice(chunkStart, this.pos)
        const escStart = this.pos
        this.pos++

        if (this.eof) this.fail('内容意外结束，转义序列不完整', escStart)

        const esc = this.src[this.pos++]
        switch (esc) {
          case '"':
            out += '"'
            break
          case "'":
            if (!this.lenient) this.fail("\\' 不是合法的 JSON 转义", escStart)
            out += "'"
            break
          case '\\':
            out += '\\'
            break
          case '/':
            out += '/'
            break
          case 'b':
            out += '\b'
            break
          case 'f':
            out += '\f'
            break
          case 'n':
            out += '\n'
            break
          case 'r':
            out += '\r'
            break
          case 't':
            out += '\t'
            break
          case 'u': {
            const hex = this.src.substr(this.pos, 4)
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              this.fail(
                `\\u 转义需要 4 位十六进制数字，实际是 "${hex}"`,
                escStart,
              )
            }
            out += String.fromCharCode(parseInt(hex, 16))
            this.pos += 4
            break
          }
          default:
            if (!this.lenient) {
              this.fail(`无效的转义序列 "\\${esc}"`, escStart)
            }
            this.warn(`无效的转义 "\\${esc}"，已按字面量处理`, escStart)
            out += esc
        }
        chunkStart = this.pos
      }
    }

    /* -- 数字 -- */

    parseNumber() {
      const start = this.pos

      if (this.peek() === '+') {
        if (!this.lenient) this.fail('数字前不能有 "+"')
        this.warn('已删除数字前的 "+"', this.pos)
        this.pos++
      }
      if (this.peek() === '-') this.pos++

      // 整数部分
      const intStart = this.pos
      while (
        !this.eof &&
        this.src[this.pos] >= '0' &&
        this.src[this.pos] <= '9'
      )
        this.pos++
      const intDigits = this.pos - intStart

      if (intDigits === 0) {
        if (this.peek() === '.' && this.lenient) {
          this.warn('已为 ".5" 形式的数字补上前导 0', start)
        } else {
          this.fail('数字缺少整数部分', start)
        }
      } else if (intDigits > 1 && this.src[intStart] === '0') {
        if (!this.lenient) this.fail('数字不能有前导 0', intStart)
        this.warn('已删除数字的前导 0', intStart)
      }

      // 小数部分
      if (this.peek() === '.') {
        this.pos++
        const fracStart = this.pos
        while (
          !this.eof &&
          this.src[this.pos] >= '0' &&
          this.src[this.pos] <= '9'
        )
          this.pos++
        if (this.pos === fracStart) {
          if (!this.lenient) this.fail('小数点后缺少数字', fracStart)
          this.warn('已删除数字末尾多余的小数点', fracStart)
        }
      }

      // 指数部分
      if (this.peek() === 'e' || this.peek() === 'E') {
        this.pos++
        if (this.peek() === '+' || this.peek() === '-') this.pos++
        const expStart = this.pos
        while (
          !this.eof &&
          this.src[this.pos] >= '0' &&
          this.src[this.pos] <= '9'
        )
          this.pos++
        if (this.pos === expStart) this.fail('指数部分缺少数字', expStart)
      }

      let raw = this.src.slice(start, this.pos)

      if (this.lenient) {
        raw = raw.replace(/^\+/, '')
        if (raw.startsWith('.')) raw = '0' + raw
        else if (raw.startsWith('-.')) raw = '-0' + raw.slice(1)
        raw = raw.replace(/^(-?)0+(\d)/, '$1$2')
        raw = raw.replace(/\.(?=$|[eE])/, '')
      }

      if (!Number.isFinite(Number(raw))) {
        this.warn(`数字 ${raw} 超出双精度浮点范围`, start)
      }
      return Node.number(raw)
    }
  }

  /* ── 对外 API ─────────────────────────────────────── */

  /**
   * @param {string} text
   * @param {{lenient?: boolean}} [options]
   * @returns {{value: object, warnings: Array}}
   * @throws {JsonError}
   */
  function parse(text, options) {
    const parser = new Parser(text, options)
    const value = parser.parse()
    return { value, warnings: parser.warnings }
  }

  global.JsonParser = { parse, JsonError, Node }
})(window)
