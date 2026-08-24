/**
 * 源码本身的卫生检查。
 *
 * 起因：写文件时不小心把字面控制字符敲进了源码（本该写成反斜杠 u 加四位
 * 十六进制的转义形式）。那种字符功能上可能没影响，但整个文件会被
 * grep / diff / 代码审查工具当成二进制，问题能一直藏着 —— diff.js 里那两处
 * 就是提交并部署之后才发现的。
 */
import fs from 'node:fs'
import path from 'node:path'
import { test, ok } from './helpers.js'

const ROOT = path.resolve(__dirname, '..')

/** 递归收集要检查的源文件。 */
function sources(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) {
      continue
    }
    const full = path.join(dir, name)
    if (fs.statSync(full).isDirectory()) sources(full, out)
    else if (/\.(js|css|html|json|md)$/.test(name)) out.push(full)
  }
  return out
}

const files = sources(ROOT, [])

/** 允许出现的控制字节：制表符、换行、回车。 */
const ALLOWED = new Set([9, 10, 13])

test('源码里没有字面控制字符', () => {
  const offenders = []

  for (const file of files) {
    const buf = fs.readFileSync(file)
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i]
      if (b >= 32 || ALLOWED.has(b)) continue

      const rel = path.relative(ROOT, file)
      const line = buf.subarray(0, i).toString('utf8').split('\n').length
      const hex = b.toString(16).padStart(4, '0')
      offenders.push(`${rel}:${line} 出现 0x${hex}，应改用转义写法`)
      break // 每个文件只报第一处，够定位了
    }
  }

  ok(offenders.length === 0, `发现字面控制字符：\n  ${offenders.join('\n  ')}`)
})

test('源码都是合法的 UTF-8', () => {
  const bad = []
  for (const file of files) {
    const buf = fs.readFileSync(file)
    // 解码再编码，字节对不上说明原文有非法序列
    if (Buffer.compare(Buffer.from(buf.toString('utf8'), 'utf8'), buf) !== 0) {
      bad.push(path.relative(ROOT, file))
    }
  }
  ok(bad.length === 0, `不是合法 UTF-8：${bad.join(', ')}`)
})

test('检查确实覆盖到了源码文件', () => {
  // 防止上面的收集逻辑写错、静默地什么都没检查
  const rel = files.map((f) => path.relative(ROOT, f))
  ok(rel.includes('src/lib/diff.js'), 'diff.js 应在检查范围内')
  ok(rel.includes('src/app.js'), 'app.js 应在检查范围内')
  ok(rel.includes('src/styles.css'), 'styles.css 应在检查范围内')
  ok(rel.includes('index.html'), 'index.html 应在检查范围内')
  ok(files.length > 10, `文件数偏少，收集逻辑可能有问题：${files.length}`)
})
