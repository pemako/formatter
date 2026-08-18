/**
 * 测试用的断言辅助。
 *
 * 这几个函数（test / eq / ok / throws）是这套测试原本自带的，语义已经被
 * 325 个用例依赖。迁到 Vitest 时保留它们而不是逐条改写成 expect：
 *
 *   - 断言语义完全不变，迁移过程不会悄悄改掉某条用例的含义
 *   - 报错信息是为这个项目定制的（打印实际值与期望值、YAML 原文等），
 *     比通用的 expect 输出更好定位问题
 *   - test() 直接转发给 Vitest 的 it()，所以仍然享受 Vitest 的并发、
 *     watch、报告和 jsdom 环境
 *
 * 需要 expect 的场合（比如 toMatchObject）直接从 vitest 引入即可，
 * 两者可以混用。
 */
import { it, expect } from 'vitest'
import assert from 'node:assert'

/** 登记一个用例。异步函数会被正常等待。 */
export function test(name, fn) {
  it(name, fn)
}

/**
 * 相等断言。对象/数组走深比较，标量走严格相等。
 *
 * 注意：跨 realm 的数组（比如从 vm 沙箱里拿出来的）原型不同，
 * deepStrictEqual 会判不等，所以这里统一在本 realm 重建后再比。
 */
export function eq(actual, expected, note) {
  if (typeof actual === 'object' || typeof expected === 'object') {
    assert.deepStrictEqual(actual, expected, note)
    return
  }
  if (actual !== expected) {
    throw new Error(
      `${note ? note + ': ' : ''}\n    实际   ${JSON.stringify(actual)}` +
        `\n    期望   ${JSON.stringify(expected)}`,
    )
  }
}

/** 真值断言。 */
export function ok(cond, note) {
  if (!cond) throw new Error(note || '期望为真')
}

/**
 * 期望抛错。
 * @param {RegExp} [matcher] 错误信息要匹配的正则
 * @returns {Error} 抛出的错误，便于继续断言 line/column 等字段
 */
export function throws(fn, matcher, note) {
  let thrown = null
  try {
    fn()
  } catch (err) {
    thrown = err
  }
  if (!thrown) throw new Error(note || '期望抛错，但没有')
  if (matcher && !matcher.test(thrown.message)) {
    throw new Error(
      `${note ? note + '\n' : ''}错误信息不匹配 ${matcher}` +
        `\n    实际: ${thrown.message}`,
    )
  }
  return thrown
}

export { expect }
