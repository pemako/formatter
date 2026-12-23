/**
 * 启动时恢复偏好的用例。
 *
 * 单独一个文件：要在 import app.js 之前把偏好写进 localStorage，才能验证
 * 「重新加载」后的初始状态。app.test.js 的模块只导入一次，做不了这件事。
 */
import { beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { test, eq, ok } from './helpers.js'

const ROOT = path.resolve(__dirname, '..')
const STORAGE_KEY = 'json-formatter-prefs'

const SEEDED = {
  mode: 'diff',
  view: 'text',
  diffSplit: true,
  paneRatio: 0.55,
  splitRatio: 0.3,
}

beforeAll(async () => {
  localStorage.setItem('formatter-lang', 'zh-CN')
  localStorage.setItem(STORAGE_KEY, JSON.stringify(SEEDED))

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  const bodyMatch = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)
  document.body.innerHTML = bodyMatch[1].replace(
    /<script[\s\S]*?<\/script>/g,
    '',
  )
  document.body.dataset.mode = 'format'

  window.Element.prototype.scrollIntoView = function () {}
  window.HTMLElement.prototype.setPointerCapture = function () {}
  window.HTMLElement.prototype.releasePointerCapture = function () {}
  window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })
  window.URL.createObjectURL = () => 'blob:stub'
  window.URL.revokeObjectURL = () => {}

  await import('../src/app.js')
})

const $ = (id) => document.getElementById(id)

test('重新加载后激活的是文本视图，分栏偏好保留', () => {
  eq(document.body.dataset.mode, 'diff', '应恢复到对比模式')
  const activeTab = document.querySelector(
    '.tabs[data-only-mode="diff"] .tab.is-active',
  )
  eq(activeTab && activeTab.dataset.view, 'text', '激活的对比 tab 应是文本')
  eq(document.querySelector('.workspace').dataset.view, 'text')
  ok($('view-text').classList.contains('is-active'), '文本视图应可见')
  eq($('diff-split').checked, true, '分栏开关应恢复为开启')

  const inputFlex = $('pane-diff-input').style.flex
  ok(/30%/.test(inputFlex), `输入区应按 splitRatio 让出宽度：${inputFlex}`)
})

test('加载偏好期间不把默认值写回 localStorage', () => {
  const prefs = JSON.parse(localStorage.getItem(STORAGE_KEY))
  eq(prefs.view, 'text', '存储里的视图不能被覆盖成 tree')
  eq(prefs.mode, 'diff', '存储里的模式应保持 diff')
  eq(prefs.diffSplit, true)
  eq(prefs.paneRatio, 0.55, '还没恢复到的比例不能被默认值覆盖')
  eq(prefs.splitRatio, 0.3)
})

test('恢复后的文本视图可以直接渲染分栏 diff', () => {
  $('input-a').value = '{"a":1}'
  $('input-b').value = '{"a":2}'
  $('btn-diff-run').dispatchEvent(new Event('click', { bubbles: true }))

  eq(
    $('output-code').querySelectorAll(':scope > .dr').length > 0,
    true,
    '应渲染分栏行',
  )
  ok($('output-code').classList.contains('is-split'), '容器应带 is-split')
})
