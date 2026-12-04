// outline-rail.test.mjs —— 正文侧边大纲悬浮条的纯逻辑回归
// 运行：cd src && node tests/outline-rail.test.mjs
//
// 表：用例 | 输入 | 期望 | 性质
//  1  位置归一 left/right/off 原样，其余（null / '' / 'LEFT' / 'top'）落 left   正例 + 负例
//  2  activeIndex 空列表 / 非数组 / pos 非数字            -1                    负例
//  3  pos 在第一个标题之前                                -1                    边界
//  4  pos 恰好等于某标题 pos                              取该条                边界
//  5  pos 落在两条之间                                    取前者                正例
//  6  pos 超过最后一条                                    取最后一条            边界
//  7  乱序 pos（脏数据）不抛异常                          返回 -1 或有限下标    负例
//  8  compactRows 空列表                                  []                    负例
//  9  条目数 <= maxRows                                   全量、gap 全 0        正例
// 10  条目数 > maxRows                                   只留一二级            正例
// 11  一二级仍超量                                       等间隔采样、首尾在列  边界
// 12  全是三级标题且超量                                 退化为全量采样        边界
// 13  当前章节被采样漏掉                                 必须出现在结果里      正例
// 14  maxRows 为 1 / 0 / NaN / 负数                      不抛、至少 1 行       负例
// 15  gap 语义：与上一行之间省略几条                     重算正确              正例

import assert from 'node:assert'
import { normalizeRailSide, activeIndex, compactRows } from '../outline-rail.js'

let pass = 0
let fail = 0
function t(name, fn) {
  try {
    fn()
    pass++
    console.log('  ok   ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name + ' —— ' + ((e && e.message) || e))
  }
}

const H = (...levels) => levels.map((lv, i) => ({ level: lv, text: 'h' + (i + 1), pos: i * 10 }))
const idx = (rows) => rows.map((r) => r.index)

t('1 位置归一：三档原样、脏值落 left', () => {
  assert.equal(normalizeRailSide('left'), 'left')
  assert.equal(normalizeRailSide('right'), 'right')
  assert.equal(normalizeRailSide('off'), 'off')
  for (const bad of [null, undefined, '', 'LEFT', 'top', 0, {}, []]) {
    assert.equal(normalizeRailSide(bad), 'left', 'bad=' + JSON.stringify(bad))
  }
})

t('2 activeIndex：空 / 非数组 / 非数字 pos', () => {
  assert.equal(activeIndex([], 10), -1)
  assert.equal(activeIndex(null, 10), -1)
  assert.equal(activeIndex(H(1, 2), NaN), -1)
  assert.equal(activeIndex(H(1, 2), undefined), -1)
})

t('3 pos 在第一个标题之前 → -1', () => {
  assert.equal(activeIndex(H(1, 2, 3), -5), -1)
})

t('4 pos 等于某标题 pos → 取该条', () => {
  assert.equal(activeIndex(H(1, 2, 3), 10), 1)
  assert.equal(activeIndex(H(1, 2, 3), 20), 2)
})

t('5 pos 落在两条之间 → 取前者', () => {
  assert.equal(activeIndex(H(1, 2, 3), 15), 1)
  assert.equal(activeIndex(H(1, 2, 3), 5), 0)
})

t('6 pos 超过最后一条 → 取最后一条', () => {
  assert.equal(activeIndex(H(1, 2, 3), 9999), 2)
})

t('7 脏 pos（缺字段 / 字符串 / NaN）不抛', () => {
  const items = [{ pos: 0 }, { pos: 'x' }, { pos: 30 }]
  const i = activeIndex(items, 40)
  assert.ok(Number.isInteger(i))
  assert.ok(i >= -1 && i < items.length)
})

t('8 compactRows：空列表 → []', () => {
  assert.deepEqual(compactRows([], 10), [])
  assert.deepEqual(compactRows(null, 10), [])
})

t('9 放得下：全量、gap 全 0', () => {
  const r = compactRows(H(1, 2, 3, 2), 10)
  assert.deepEqual(idx(r), [0, 1, 2, 3])
  assert.deepEqual(r.map((x) => x.gap), [0, 0, 0, 0])
})

t('10 超量：优先保留一二级标题', () => {
  // 1,3,3,3,2,3,3,3,1 —— 一二级是 0 与 4、8
  const items = H(1, 3, 3, 3, 2, 3, 3, 3, 1)
  const r = compactRows(items, 4, -1)
  assert.deepEqual(idx(r), [0, 4, 8])
})

t('11 一二级仍超量：等间隔采样且首尾在列', () => {
  const levels = []
  for (let i = 0; i < 20; i++) levels.push(1)
  const r = compactRows(H(...levels), 5, -1)
  assert.equal(r.length, 5)
  assert.equal(r[0].index, 0)
  assert.equal(r[r.length - 1].index, 19)
  // 严格递增且不重复
  for (let k = 1; k < r.length; k++) assert.ok(r[k].index > r[k - 1].index)
})

t('12 全是三级且超量：退化为全量采样', () => {
  const levels = []
  for (let i = 0; i < 30; i++) levels.push(3)
  const r = compactRows(H(...levels), 6, -1)
  assert.equal(r.length, 6)
  assert.equal(r[0].index, 0)
  assert.equal(r[r.length - 1].index, 29)
})

t('13 当前章节被采样漏掉时必须补进来', () => {
  const levels = []
  for (let i = 0; i < 40; i++) levels.push(1)
  const r = compactRows(H(...levels), 5, 33)
  assert.ok(idx(r).includes(33), 'active 33 不在 ' + JSON.stringify(idx(r)))
  for (let k = 1; k < r.length; k++) assert.ok(r[k].index > r[k - 1].index)
})

t('14 maxRows 非法：不抛且至少 1 行', () => {
  for (const bad of [null, 0, -3, NaN, 'x']) {
    const r = compactRows(H(1, 2, 3), bad)
    assert.ok(r.length >= 1, 'bad=' + String(bad))
  }
})

t('15 gap = 与上一行之间省略的条数', () => {
  // 1,3,3,3,1 → 采样后 0 与 4，中间省 3 条
  const items = H(1, 3, 3, 3, 1)
  const r = compactRows(items, 2, -1)
  assert.deepEqual(idx(r), [0, 4])
  assert.equal(r[0].gap, 0)
  assert.equal(r[1].gap, 3)
})

console.log('\n' + (fail ? 'FAILED' : 'OK') + '  ' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
