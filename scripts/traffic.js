/**
 * 看 f.mk4.top 的访问统计。
 *
 *   node scripts/traffic.js           # 近 24 小时
 *   node scripts/traffic.js 7         # 近 7 天（按天汇总）
 *
 * 数据来自 Cloudflare 的边缘统计 —— 在代理层就算好了，不需要往页面注入
 * 任何脚本，所以「数据不离开浏览器」这个承诺不受影响。
 *
 * 复用 wrangler login 留下的 OAuth token，不用额外配 API Key。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOST = process.env.TRAFFIC_HOST || 'f.mk4.top'
const ZONE = process.env.CF_ZONE_ID || '49d46bfbf7940cf8166beffad98f46ef'

/** 从 wrangler 的配置里取 OAuth token。 */
function token() {
  const p = path.join(
    os.homedir(),
    'Library/Preferences/.wrangler/config/default.toml',
  )
  if (!fs.existsSync(p)) {
    console.error('找不到 wrangler 配置，先跑一次 npx wrangler login')
    process.exit(1)
  }
  const m = /oauth_token\s*=\s*"([^"]+)"/.exec(fs.readFileSync(p, 'utf8'))
  if (!m) {
    console.error('配置里没有 oauth_token，重新跑 npx wrangler login')
    process.exit(1)
  }
  return m[1]
}

async function query(gql) {
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: gql }),
  })
  const json = await res.json()
  if (json.errors) {
    console.error('查询失败:', json.errors[0]?.message)
    process.exit(1)
  }
  return json.data.viewer.zones[0]
}

const days = Number(process.argv[2] || 0)

if (days > 1) {
  // 按天汇总。httpRequests1dGroups 是 zone 级别的，拿不到单个 hostname，
  // 所以这里报的是整个域的量，仅供看趋势。
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  const z = await query(`{ viewer { zones(filter:{zoneTag:"${ZONE}"}) {
    httpRequests1dGroups(limit:${days}, filter:{date_geq:"${since}"}) {
      sum { requests bytes } uniq { uniques } dimensions { date }
    } } } }`)

  console.log(`\n整个 ${ZONE.slice(0, 8)}… 域，近 ${days} 天（按天）`)
  console.log('  日期          请求      独立访客     流量')
  console.log('  ' + '─'.repeat(46))
  for (const r of z.httpRequests1dGroups) {
    const mb = (r.sum.bytes / 1048576).toFixed(1)
    console.log(
      `  ${r.dimensions.date}  ${String(r.sum.requests).padStart(7)}` +
        `  ${String(r.uniq.uniques).padStart(9)}  ${mb.padStart(8)} MB`,
    )
  }
  console.log('\n  注：按天的接口只能到域级别，拿不到单个子域。')
  console.log('      要看 f.mk4.top 单独的量，不带参数跑（近 24 小时）。\n')
} else {
  // 近 24 小时可以按 hostname 拆。这个接口一次最多查 1 天。
  const since =
    new Date(Date.now() - 23 * 36e5).toISOString().slice(0, 19) + 'Z'
  const z = await query(`{ viewer { zones(filter:{zoneTag:"${ZONE}"}) {
    httpRequestsAdaptiveGroups(limit:50, filter:{
      datetime_geq:"${since}", clientRequestHTTPHost:"${HOST}"
    }) { count sum { visits edgeResponseBytes } } } } }`)

  const g = z.httpRequestsAdaptiveGroups[0]
  console.log(`\n${HOST} 近 24 小时`)
  if (!g) {
    console.log('  暂无数据（统计有几分钟延迟）\n')
  } else {
    const mb = (g.sum.edgeResponseBytes / 1048576).toFixed(2)
    console.log(`  请求  ${g.count}`)
    console.log(`  访问  ${g.sum.visits}`)
    console.log(`  流量  ${mb} MB\n`)
  }
}
