/**
 * 可折叠的 JSON 树形视图。
 *
 * 子节点采用懒渲染：只有展开过的节点才会真正创建 DOM，
 * 因此打开几 MB 的文件时首屏依然很快。
 * 超长的数组/对象按批次渲染（每批 200 条），末尾给一个「显示更多」按钮。
 *
 * 搜索走的是数据模型而不是 DOM，所以折叠着的分支同样能被搜到，
 * 命中后再按路径把祖先逐层展开。
 */
(function (global) {
  'use strict';

  const CHUNK = 200;          // 每批渲染的子节点数
  const AUTO_EXPAND_DEPTH = 2; // 初始自动展开的层数
  const PREVIEW_LIMIT = 60;    // 折叠时预览文本的最大长度

  const { quote } = global.JsonFormatter;

  /* ── 辅助 ─────────────────────────────────────────── */

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  /** 折叠状态下显示的内容摘要，如 {name: "Ada", age: 36, …} */
  function preview(node) {
    if (node.t === 'object') {
      if (node.entries.length === 0) return '{}';
      const parts = [];
      let len = 0;
      for (const e of node.entries) {
        const part = `${e.key}: ${scalarText(e.value)}`;
        if (len + part.length > PREVIEW_LIMIT) { parts.push('…'); break; }
        parts.push(part);
        len += part.length + 2;
      }
      return `{ ${parts.join(', ')} }`;
    }
    if (node.items.length === 0) return '[]';
    const parts = [];
    let len = 0;
    for (const item of node.items) {
      const part = scalarText(item);
      if (len + part.length > PREVIEW_LIMIT) { parts.push('…'); break; }
      parts.push(part);
      len += part.length + 2;
    }
    return `[ ${parts.join(', ')} ]`;
  }

  function scalarText(node) {
    switch (node.t) {
      case 'object': return node.entries.length ? '{…}' : '{}';
      case 'array':  return node.items.length ? '[…]' : '[]';
      case 'string': return JSON.stringify(node.v.length > 24 ? node.v.slice(0, 24) + '…' : node.v);
      case 'number': return node.raw;
      case 'bool':   return node.v ? 'true' : 'false';
      case 'null':   return 'null';
    }
  }

  const isBranch = (node) => node.t === 'object' || node.t === 'array';

  const childCount = (node) =>
    node.t === 'object' ? node.entries.length : node.t === 'array' ? node.items.length : 0;

  /** 取第 i 个子节点的 {key, node}；key 对数组来说是下标。 */
  function childAt(node, i) {
    return node.t === 'object'
      ? { key: node.entries[i].key, node: node.entries[i].value }
      : { key: i, node: node.items[i] };
  }

  /** 把路径数组转成 JSONPath 形式：$.users[0].name */
  function pathToString(path) {
    let out = '$';
    for (const seg of path) {
      if (typeof seg === 'number') out += `[${seg}]`;
      else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(seg)) out += `.${seg}`;
      else out += `[${JSON.stringify(seg)}]`;
    }
    return out;
  }

  /* ── 视图 ─────────────────────────────────────────── */

  class TreeView {
    constructor(container, hooks) {
      this.container = container;
      this.hooks = hooks || {};
      this.root = null;
      this.matches = [];
      this.matchIndex = -1;

      // 展开/折叠、复制路径统一走事件委托，避免给每行都挂监听
      container.addEventListener('click', (event) => {
        const twisty = event.target.closest('.twisty');
        if (twisty) {
          const nodeEl = twisty.closest('.node');
          this.toggle(nodeEl, !nodeEl.classList.contains('is-collapsed'));
          return;
        }
        const copyBtn = event.target.closest('.copy-path');
        if (copyBtn) {
          const nodeEl = copyBtn.closest('.node');
          if (this.hooks.onCopyPath) this.hooks.onCopyPath(nodeEl.dataset.path);
        }
      });
    }

    /* -- 渲染 -- */

    render(rootNode) {
      this.root = rootNode;
      this.clearSearch();
      this.container.textContent = '';
      this.container.appendChild(this.buildNode(rootNode, null, [], 0));
    }

    /**
     * 造一行（外加一个懒填充的子节点容器）。
     * @param {object} node   数据节点
     * @param {string|number|null} key  在父节点中的键；根节点为 null
     * @param {Array} path    从根到本节点的路径
     * @param {number} depth
     */
    buildNode(node, key, path, depth) {
      const wrap = el('div', 'node');
      wrap.dataset.path = pathToString(path);
      wrap._node = node;
      wrap._path = path;
      wrap._depth = depth;

      const row = el('div', 'node-row');

      if (isBranch(node) && childCount(node) > 0) {
        row.appendChild(el('button', 'twisty'));
      } else {
        row.appendChild(el('div', 'twisty-spacer'));
      }

      if (key !== null) {
        const keyText = typeof key === 'number' ? `${key}` : quote(key);
        const keyEl = el('span', typeof key === 'number' ? 'tok-punct node-key' : 'tok-key node-key', keyText);
        row.appendChild(keyEl);
        row.appendChild(el('span', 'tok-punct', ':'));
      }

      if (isBranch(node)) {
        const n = childCount(node);
        const open = node.t === 'object' ? '{' : '[';
        const close = node.t === 'object' ? '}' : ']';

        row.appendChild(el('span', 'tok-punct', n ? open : open + close));
        if (n) {
          row.appendChild(el('span', 'node-count',
            node.t === 'object' ? ` ${n} 个键 ` : ` ${n} 项 `));
          row.appendChild(el('span', 'node-preview', preview(node)));
          row.appendChild(el('span', 'tok-punct node-close', close));
        }
      } else {
        row.appendChild(this.buildScalar(node));
      }

      const copyBtn = el('button', 'copy-path', '⧉');
      copyBtn.title = '复制路径';
      row.appendChild(copyBtn);

      wrap.appendChild(row);

      if (isBranch(node) && childCount(node) > 0) {
        wrap.appendChild(el('div', 'node-children'));
        const shouldExpand = depth < AUTO_EXPAND_DEPTH;
        if (shouldExpand) this.fill(wrap);
        else wrap.classList.add('is-collapsed');
      }
      return wrap;
    }

    buildScalar(node) {
      switch (node.t) {
        case 'string': return el('span', 'tok-string node-value', quote(node.v));
        case 'number': return el('span', 'tok-number node-value', node.raw);
        case 'bool':   return el('span', 'tok-bool node-value', node.v ? 'true' : 'false');
        default:       return el('span', 'tok-null node-value', 'null');
      }
    }

    /** 往子容器里再填一批子节点（首次调用即完成懒渲染）。 */
    fill(nodeEl) {
      const box = nodeEl.querySelector(':scope > .node-children');
      if (!box) return;                     // 叶子节点没有子容器

      const node = nodeEl._node;
      const total = childCount(node);
      const start = box._filled || 0;
      if (start >= total) return;

      const end = Math.min(start + CHUNK, total);
      const frag = document.createDocumentFragment();

      for (let i = start; i < end; i++) {
        const { key, node: child } = childAt(node, i);
        frag.appendChild(this.buildNode(child, key, nodeEl._path.concat(key), nodeEl._depth + 1));
      }

      const oldMore = box.querySelector(':scope > .more-btn');
      if (oldMore) oldMore.remove();

      box.appendChild(frag);
      box._filled = end;

      if (end < total) {
        const more = el('button', 'btn more-btn', `显示更多（还有 ${total - end} 条）`);
        more.addEventListener('click', () => this.fill(nodeEl));
        box.appendChild(more);
      }
    }

    /* -- 展开 / 折叠 -- */

    toggle(nodeEl, collapse) {
      if (collapse) {
        nodeEl.classList.add('is-collapsed');
      } else {
        this.fill(nodeEl);                   // 懒渲染在这里兑现
        nodeEl.classList.remove('is-collapsed');
      }
    }

    expandAll() {
      // 展开会不断产生新节点，所以循环直到没有折叠节点为止
      for (let guard = 0; guard < 500; guard++) {
        const collapsed = this.container.querySelectorAll('.node.is-collapsed');
        const pending = this.container.querySelectorAll('.more-btn');
        if (!collapsed.length && !pending.length) break;
        collapsed.forEach((n) => this.toggle(n, false));
        pending.forEach((btn) => btn.click());
      }
    }

    collapseAll() {
      this.container.querySelectorAll('.node').forEach((n) => {
        if (n.querySelector(':scope > .node-children')) n.classList.add('is-collapsed');
      });
      // 根节点保持展开，否则界面上只剩一行
      const root = this.container.querySelector(':scope > .node');
      if (root) this.toggle(root, false);
    }

    /* -- 搜索 -- */

    /**
     * 在数据模型里搜索，返回命中数。
     * 键和标量值都参与匹配，大小写不敏感。
     */
    search(query) {
      this.clearSearch();
      const needle = query.trim().toLowerCase();
      if (!needle || !this.root) return 0;

      const matches = [];
      const LIMIT = 2000;   // 命中过多时截断，避免展开整棵树把页面卡住

      const walk = (node, path) => {
        if (matches.length >= LIMIT) return;

        if (node.t === 'object') {
          for (const entry of node.entries) {
            const childPath = path.concat(entry.key);
            if (entry.key.toLowerCase().includes(needle)) {
              matches.push({ path: childPath, where: 'key' });
            }
            walk(entry.value, childPath);
          }
          return;
        }
        if (node.t === 'array') {
          node.items.forEach((item, i) => walk(item, path.concat(i)));
          return;
        }
        const text = node.t === 'string' ? node.v
                   : node.t === 'number' ? node.raw
                   : node.t === 'bool'   ? String(node.v)
                   : 'null';
        if (text.toLowerCase().includes(needle)) {
          matches.push({ path, where: 'value' });
        }
      };

      walk(this.root, []);

      this.matches = matches;
      this.needle = needle;
      this.matchIndex = -1;
      this.truncated = matches.length >= LIMIT;
      return matches.length;
    }

    clearSearch() {
      this.matches = [];
      this.matchIndex = -1;
      this.needle = '';
      this.truncated = false;
      this.container.querySelectorAll('mark.hit').forEach((mark) => {
        const parent = mark.parentNode;
        parent.replaceChild(document.createTextNode(mark.textContent), mark);
        parent.normalize();
      });
    }

    /** 跳到第 delta 步之后的命中（delta 为 +1 / -1）。 */
    step(delta) {
      if (!this.matches.length) return null;
      this.matchIndex = (this.matchIndex + delta + this.matches.length) % this.matches.length;
      this.showMatch(this.matchIndex);
      return this.matchIndex;
    }

    showMatch(index) {
      const match = this.matches[index];
      if (!match) return;

      this.container.querySelectorAll('mark.hit').forEach((m) => m.classList.remove('is-current'));

      const nodeEl = this.reveal(match.path);
      if (!nodeEl) return;

      const row = nodeEl.querySelector(':scope > .node-row');
      const target = row.querySelector(match.where === 'key' ? '.node-key' : '.node-value');
      if (target) this.highlight(target, true);

      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }

    /** 沿路径把祖先逐层展开（含按需加载后续批次），返回目标节点元素。 */
    reveal(path) {
      let nodeEl = this.container.querySelector(':scope > .node');
      if (!nodeEl) return null;

      for (const seg of path) {
        // 走到这里 nodeEl 一定是分支（路径还没走完），但叶子节点没有
        // .node-children 容器，防一手避免后面读 _filled 时崩掉
        const box = nodeEl.querySelector(':scope > .node-children');
        if (!box) return null;

        this.toggle(nodeEl, false);

        const node = nodeEl._node;
        const index = typeof seg === 'number'
          ? seg
          : node.entries.findIndex((e) => e.key === seg);
        if (index < 0) return null;

        // 目标还没渲染到，就继续加载后续批次
        let guard = 0;
        while ((box._filled || 0) <= index && guard++ < 1000) this.fill(nodeEl);

        const children = box.querySelectorAll(':scope > .node');
        nodeEl = children[index];
        if (!nodeEl) return null;
      }

      // 目标本身若是分支，展开它，好让命中行连带内容一起可见
      if (nodeEl.querySelector(':scope > .node-children')) this.toggle(nodeEl, false);
      return nodeEl;
    }

    /** 把元素里所有匹配 needle 的片段包进 <mark>。 */
    highlight(target, current) {
      if (!this.needle) return;
      const text = target.textContent;
      const lower = text.toLowerCase();

      let from = 0;
      const frag = document.createDocumentFragment();
      for (;;) {
        const at = lower.indexOf(this.needle, from);
        if (at === -1) break;
        if (at > from) frag.appendChild(document.createTextNode(text.slice(from, at)));
        const mark = el('mark', current ? 'hit is-current' : 'hit',
                        text.substr(at, this.needle.length));
        frag.appendChild(mark);
        from = at + this.needle.length;
      }
      if (from === 0) return;                       // 没匹配上（例如引号导致的偏差）
      if (from < text.length) frag.appendChild(document.createTextNode(text.slice(from)));

      target.textContent = '';
      target.appendChild(frag);
    }
  }

  global.JsonTree = { TreeView, pathToString };
})(window);
