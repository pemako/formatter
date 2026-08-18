/**
 * 生成手动测试用的大 JSON 样本。
 *
 *   node scripts/gen-test-data.js 1 5 25             # 写到 ./test-data
 *   node scripts/gen-test-data.js --out /tmp/data 25 # 指定目录
 *   FORMATTER_TEST_DATA=/tmp/data node scripts/gen-test-data.js 25
 *
 * 输出目录优先级：--out 参数 > FORMATTER_TEST_DATA 环境变量 > ./test-data
 * 目录不存在会自动建。
 *
 * 注意：应用的「打开文件」上限是 25 MB（见 src/app.js 的 loadFile），
 * 超过会被直接拒绝。想造更大的文件用来测这个拒绝路径当然可以，
 * 但那些文件没法走正常流程，得靠粘贴或改上限才能进到解析这一步。
 */
import fs from 'node:fs'
import path from 'node:path'

const CITIES = ['北京', '上海', '深圳', 'Berlin', 'Tokyo', 'San Francisco']
const TAGS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon']

const makeRecord = (i) => ({
  id: i,
  uuid: `e7b1${((i * 2654435761) % 0xffffffff).toString(16).padStart(8, '0')}-4c1a-11ef-9d2b`,
  name: `用户 ${i}`,
  email: `user${i}@example.com`,
  active: i % 3 !== 0,
  score: Number((((i * 37) % 1000) / 10).toFixed(2)),
  tags: TAGS.slice(0, (i % 5) + 1),
  profile: {
    city: CITIES[i % CITIES.length],
    joined: `2026-0${(i % 9) + 1}-1${i % 9}`,
    bio:
      i % 13 === 0
        ? null
        : `这是第 ${i} 位用户的简介，包含中文、"引号" 与 \\ 反斜杠`,
    settings: {
      theme: i % 2 ? 'dark' : 'light',
      notify: i % 5 === 0,
      limit: i % 100,
      nested: { deep: { deeper: [i, i + 1, i + 2] } },
    },
  },
  history: [
    { at: `2026-08-1${i % 9}`, action: 'login', ok: true, ms: i % 500 },
    {
      at: `2026-08-1${(i + 1) % 9}`,
      action: 'update',
      ok: i % 7 !== 0,
      ms: i % 300,
    },
    {
      at: `2026-08-1${(i + 2) % 9}`,
      action: 'export',
      ok: i % 11 !== 0,
      ms: i % 900,
    },
  ],
  balance: i % 17 === 0 ? 0 : Number((i * 1.37).toFixed(4)),
})

// 顺手放一组边界值，方便手测时核对（与已有样本一致）
const EDGE = {
  bigInt: 9007199254740993,
  tiny: 1e-320,
  huge: 1e308,
  negZero: -0,
  emptyObj: {},
  emptyArr: [],
  unicode: '中文 emoji 😀 换行\n制表\t',
}

/**
 * 逐条写盘，不在内存里拼整个字符串。
 *
 * JSON.stringify 一个 50 MB 的结果没问题，但把 50 MB 的记录数组先攒在
 * 内存里再序列化会占好几百 MB；而且 V8 的字符串有长度上限，越往上越危险。
 * 流式写入的内存占用与文件大小无关。
 */
function write(targetMB, dir) {
  const target = targetMB * 1024 * 1024
  const file = path.join(dir, `test-${targetMB}mb.json`)
  const fd = fs.openSync(file, 'w')

  const head =
    '{\n' +
    `  "generated": "2026-08-18",\n` +
    `  "note": "手动性能测试样本 ${targetMB} MB",\n` +
    `  "edge": ${JSON.stringify(EDGE, null, 2).split('\n').join('\n  ')},\n` +
    '  "records": [\n'
  fs.writeSync(fd, head)

  // 按 UTF-8 字节数计，不是字符数 —— 中文一个字符占 3 字节，
  // 用 length 会让文件比目标大出 4% 左右，刚好可能顶破上传上限
  const bytes = (s) => Buffer.byteLength(s, 'utf8')
  let written = bytes(head)
  let i = 0
  // 尾部大约就这么长，留出来免得超出目标
  const tailBudget = 64

  for (;;) {
    // 每条记录缩进 4 格，与已有样本的排版一致
    const body = JSON.stringify(makeRecord(i), null, 2)
      .split('\n')
      .map((l) => '    ' + l)
      .join('\n')
    const chunk = (i === 0 ? '' : ',\n') + body

    const size = bytes(chunk)
    if (written + size + tailBudget > target && i > 0) break
    fs.writeSync(fd, chunk)
    written += size
    i++
  }

  const tail = `\n  ],\n  "count": ${i}\n}\n`
  fs.writeSync(fd, tail)
  fs.closeSync(fd)

  const size = fs.statSync(file).size
  return { file, size, count: i }
}

/* ── 命令行 ──────────────────────────────────────────── */

const argv = process.argv.slice(2)

let outDir = process.env.FORMATTER_TEST_DATA || 'test-data'
const sizes = []

for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--out' || argv[i] === '-o') {
    outDir = argv[++i]
    if (!outDir) {
      console.error('--out 后面要跟目录路径')
      process.exit(1)
    }
    continue
  }
  const n = Number(argv[i])
  if (Number.isFinite(n) && n > 0) sizes.push(n)
  else {
    console.error(`无法识别的参数：${argv[i]}`)
    process.exit(1)
  }
}

if (!sizes.length) {
  console.error(
    '用法：node scripts/gen-test-data.js [--out <目录>] <MB> [<MB> ...]\n' +
      '例：  node scripts/gen-test-data.js 1 5 25\n' +
      '      node scripts/gen-test-data.js --out /tmp/data 25',
  )
  process.exit(1)
}

const DIR = path.resolve(outDir)
fs.mkdirSync(DIR, { recursive: true })
console.log(`输出目录：${DIR}\n`)

const mb = (n) => (n / 1024 / 1024).toFixed(2)

for (const s of sizes) {
  const r = write(s, DIR)
  const lines = fs.readFileSync(r.file, 'utf8').split('\n').length
  console.log(
    `test-${s}mb.json  ${mb(r.size).padStart(6)} MB  ` +
      `${String(r.count).padStart(7)} 条  ${lines.toLocaleString().padStart(11)} 行`,
  )
}
