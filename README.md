# JSON / YAML Formatter

JSON 与 YAML 的格式化、校验、压缩、树形浏览和互转工具。

https://f.mk4.top

纯静态页面，没有运行时依赖。解析与渲染都在浏览器本地完成，不会向外发送请求。

## 功能

- **双格式互转**：输入支持 JSON、YAML 或自动识别，输出格式单独选择，四种组合都可用：JSON→JSON、YAML→YAML、JSON→YAML、YAML→JSON。两种格式共用同一棵节点树，转换不经过中间文本。
- **格式化 / 压缩**：缩进可选 2/3/4 空格或 Tab（YAML 不支持 Tab 缩进，会退回 2 空格）。压缩后状态栏显示体积变化，YAML 压缩使用流式写法 `{a: 1, b: [1, 2]}`。
- **校验**：报错定位到行列并标明格式，出错行在行号槽高亮，可跳转并选中出错字符。
- **修复**：JSON 走容错解析，修复常见手写问题；YAML 做规范化重排（统一缩进与引号、去掉注释）。结果写回输入框时保留输入格式。

  | 输入                                  | 修复为                            |
  | ------------------------------------- | --------------------------------- |
  | `{'a': 'b'}`                          | `{"a": "b"}`                      |
  | `{a: 1}`                              | `{"a": 1}`                        |
  | `{"a":1,}` / `[1,2,]`                 | 去掉尾随逗号                      |
  | `// 注释`、`/* 注释 */`               | 删除                              |
  | `True` / `None` / `NaN` / `undefined` | `true` / `null` / `null` / `null` |
  | `+1` / `.5` / `01` / `2.`             | `1` / `0.5` / `1` / `2`           |
  | `{"a":1 "b":2}`                       | 补上缺失的逗号                    |
  | 字符串里的裸换行                      | 转义为 `\n`                       |

  括号不闭合等结构性错误仍然报错，不会猜测。

- **树形视图**：节点可折叠，折叠时显示内容预览和子项数量；悬停可复制 JSONPath（如 `$.users[0].name`）。YAML 输入同样可用。
- **搜索**：键和值都参与匹配，不区分大小写。折叠的分支也能搜到，命中后自动展开并滚动定位。
- **对比**：顶栏切到「对比」后粘贴两份内容，按结构比较而不是按文本行比较。详见下文。
- **手机与平板**：窄屏或矮屏时一次显示一个面板，顶部切换条在对比模式下有三档（原内容 / 新内容 / 差异）。工具栏横向滚动，小屏隐藏行号槽和输入格式下拉。横屏时工具栏与搜索栏合并为一行。
- **中英切换**：顶栏语言按钮切换中英文，初始语言跟随浏览器，选择保存在 localStorage。解析器错误信息目前只有中文。
- **其他**：亮色/暗色主题、拖放或打开文件（上限 25 MB，支持 `.json`/`.yaml`/`.yml`）、复制、下载（扩展名跟随输出格式）、可拖动的分栏、设置持久化。

## 对比

比较的是结构，键序、缩进、`1.0` 与 `1` 这类写法差异不算改动，JSON 和 YAML 可以混着比。差异分四类并在状态栏计数：

| 类别       | 例子                                         |
| ---------- | -------------------------------------------- |
| 新增       | 只在新内容里出现的键或数组项                 |
| 删除       | 只在原内容里出现的键或数组项                 |
| 值变化     | `8080` → `9090`、`"1"` → `1`                 |
| 仅写法不同 | `1.0`↔`1`、`1e3`↔`1000`、键序不同、JSON↔YAML |

解析器保留数字的原始字面量，所以 `9007199254740993` 与 `9007199254740992` 会报为值变化，基于 `JSON.parse` 的工具会漏报。

数组按三级策略配对：元素是记录且存在两侧唯一的字段（`id`、`sku`、`email` 等，自动探测）时按字段配对；否则用 LCS；规模超过 400 万单元时退回按位置比对，并在状态栏提示。

差异有两种视图：

- **差异树**：默认展开有差异的路径，格式无关，JSON 与 YAML 都能比。
- **文本**：默认是单列 `-`/`+`，用 `~` 标出仅写法不同；可切换左右分栏，左侧改动前、右侧改动后。以 JSON 呈现：

```
  {
-   "version": "1.0.0",
+   "version": "1.1.0",
    "name": "JSON Formatter",
~   "settings": {
-     "theme": "auto",
+     "theme": "dark",
      "sortKeys": false
    },
~   "rating": 4.8 → 4.80,
+   "license": "MIT",
-   "deprecated": ["oldApi"]
  }
```

文本视图渲染的是合并树，不是对两份文本做行 diff，因此与差异树的判定一致。输出同时包含 `-` 和 `+` 行，不是合法 JSON。分栏视图不做虚拟滚动，上限 4000 行，超出会提示；单列视图使用虚拟滚动。

两个视图支持「上一个/下一个差异」跳转和「只看差异」过滤，共用同一套差异序号。「只看差异」会把未变内容折叠成 `⋯`。

## 快捷键

| 键                        | 作用                           |
| ------------------------- | ------------------------------ |
| `Ctrl/Cmd + Enter`        | 格式化（对比模式下为「对比」） |
| `Ctrl/Cmd + M`            | 压缩（对比模式下无效）         |
| `Ctrl/Cmd + F`            | 聚焦搜索框（树形视图下）       |
| `Ctrl/Cmd + S`            | 下载（对比模式下无效）         |
| `Enter` / `Shift + Enter` | 搜索框内跳下一个 / 上一个      |

## 实现要点

### 手写解析器

`parser.js` 是手写的递归下降解析器，没有使用 `JSON.parse`，原因有三：

1. 报错能精确到行、列和字符偏移。
2. 节点保留数字原始字面量，`9007199254740993` 和 `1e400` 原样输出。
3. 对象用有序 entries 数组表示，重复键不丢失，并作为警告报出。

`yaml.js` 产出的节点结构与 `parser.js` 一致，树形视图、统计和序列化器都直接复用。两种格式的互转就是「用 A 解析，用 B 序列化」。

### YAML 支持范围

支持块映射与块序列（含 `- key: value` 紧凑写法）、流式集合 `{}`/`[]`（可跨行）、三种标量风格、块标量 `|` 与 `>`（含 `-`/`+` 截断和显式缩进指示）、注释、多文档 `---`、锚点 `&`/别名 `*`/合并键 `<<`、`!!str` 等标准标签。

不支持的写法会给出明确报错：显式复杂键 `? key`、用集合或别名当映射键。

标量按 YAML 1.2 core schema 解析，`yes`/`no`/`on`/`off` 都按字符串处理，遇到这些词会提示与 YAML 1.1 的分歧；序列化时也会加引号。

### 性能

解析是线性的，约 3 MB 输入 JSON 解析约 50 ms、YAML 约 100 ms，瓶颈在 DOM 渲染，因此：

- 输出文本视图使用虚拟滚动，DOM 里只保留视口内的行；行号槽同理。1 MB 文件的 DOM 元素从 14 万降到 125 个。
- 输入框保持原生 `<textarea>`，不做语法高亮；树形视图懒渲染，搜索基于数据模型而非 DOM。
- 「全部展开 / 全部折叠」有节点预算（单次最多新建 5000 个 DOM 节点），耗时与文件大小无关，超出预算会提示实际展开数量。
- 递归深度上限 1000 层，超出返回正常错误。

### 移动端

- 窄屏或矮屏（`(max-width: 640px), (max-height: 500px)`）一次只显示一个面板，格式化/压缩后自动切到输出面板。
- 工具栏横向滚动，常用按钮在左侧；小屏隐藏行号槽和输入格式下拉。
- 输入框字号固定 16px，避免 iOS 聚焦时自动放大页面；使用 `env(safe-area-inset-*)` 避让刘海和底部手势条。

## 项目结构

```
index.html            页面结构（Vite 入口）
src/
  app.js              事件绑定、格式识别、状态栏、行号、分栏、持久化
  styles.css          样式（亮/暗双主题）
  lib/
    parser.js         手写 JSON 解析器
    formatter.js      JSON 序列化（格式化 / 压缩 / 高亮）与统计
    yaml.js           YAML 解析与序列化
    diff.js           结构 diff：合并树与统一 diff 文本渲染
    tree.js           可折叠树形视图、搜索与差异渲染
    i18n.js           中英文文案
tests/
  helpers.js          断言辅助（test / eq / ok / throws）
  parser.test.js      JSON 解析与序列化
  yaml.test.js        YAML 解析、序列化、互转
  diff.test.js        结构 diff（数组策略、大整数精度、文本视图）
  source.test.js      源码卫生（控制字符、UTF-8）
  tree.test.js        树形视图 DOM 与差异渲染
  app.test.js         应用层集成
scripts/
  gen-test-data.js    生成测试样本
  perf-scale.js       分级性能测试（解析 / 序列化 / DOM）
  tree-perf.js        树形视图展开与折叠性能测试
  traffic.js          Cloudflare 流量统计
wrangler.json         Cloudflare Workers 部署配置
docker/nginx.conf     容器内 nginx 配置
```

`src/lib/` 下除 `tree.js` 是视图层外，其余都是不碰 DOM 的纯逻辑，依赖关系无环：`yaml` 依赖 `parser`/`formatter`，`diff` 依赖 `formatter`，`tree` 依赖 `formatter`/`i18n`，`app` 依赖以上全部。

## 开发

```bash
npm install
npm run dev        # 本地开发
npm run build      # 构建到 dist/
npm run preview    # 预览 dist/
npm run format     # Prettier 格式化
```

`vite.config.js` 中 `base` 设为 `'./'`，`dist/` 可以放在任意子目录，直接双击 `dist/index.html` 也能打开。部署到固定路径时改成对应前缀。

## 部署

线上地址：https://f.mk4.top

### Cloudflare Workers

```bash
npm run deploy     # build + wrangler deploy
```

首次使用先运行 `npx wrangler login`。配置在 `wrangler.json`，`assets.directory` 指向 `dist/`，`routes` 声明自定义域名，不需要 Worker 代码。

自定义域名的 hostname 上不能已有 A/CNAME 记录，否则报 `code: 100117`，需要先在 DNS 面板删除。绑定后几分钟内的 522 是证书签发过程，不用改配置。

### 流量统计

```bash
npm run traffic           # f.mk4.top 近 24 小时
node scripts/traffic.js 7 # 整个域近 7 天（按天）
```

数据来自 Cloudflare 边缘统计，不需要向页面注入脚本。近 24 小时可按 hostname 拆分，按天汇总只能到域级别。也可在 Cloudflare 的 Analytics & Logs → Traffic 中按 Hostname 查看。

### Docker

```bash
docker build -t json-yaml-formatter .
docker run -p 8080:80 json-yaml-formatter
# 或
docker compose up --build   # 映射到 8081
```

多阶段构建：node 打包，nginx 托管，最终镜像只包含静态文件和 nginx。nginx 配置见 `docker/nginx.conf`。

### 其他静态托管

运行 `npm run build` 后部署 `dist/` 即可。

## 测试

```bash
npm test           # 全部测试
npm run test:watch # 监听模式
```

使用 Vitest，DOM 用例运行在 jsdom 环境。断言辅助 `test / eq / ok / throws` 在 `tests/helpers.js`，也可以直接引入 Vitest 的 `expect`。

性能测试单独运行：

```bash
# 生成样本（默认写到 ./test-data）
node scripts/gen-test-data.js 1 2 5 10 25
node scripts/gen-test-data.js --out /tmp/data 25

# 解析 / 序列化 / DOM 耗时
node scripts/perf-scale.js              # 默认 2 / 10 / 20 / 30 MB
node scripts/perf-scale.js 2 50

# 树形视图展开 / 折叠
node scripts/tree-perf.js test-2mb.json test-10mb.json
node scripts/tree-perf.js --dir /tmp/data test-25mb.json
```

数据目录优先级：`--out` / `--dir` 参数 > `FORMATTER_TEST_DATA` 环境变量 > `./test-data`。

应用的「打开文件」上限是 25 MB，更大的样本需要通过粘贴输入。
