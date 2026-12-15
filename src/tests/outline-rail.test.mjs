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
// 16  数组里有 null 成员                                不被当成 pos 0         负例
// 17  railPlacement 首选左 / 右且放得下                  按首选                正例
// 18  railPlacement 首选那侧没空间                       自动换另一侧          边界
// 19  railPlacement 两侧都挤不下                         null                  负例
// 20  railPlacement 开了行号                             不吃左侧内边距         正例

import assert from 'node:assert'
import { normalizeRailSide, activeIndex, compactRows, railPlacement } from '../outline-rail.js'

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

t('1 位置归一：三档原样、脏值落 right（默认右）', () => {
  assert.equal(normalizeRailSide('left'), 'left')
  assert.equal(normalizeRailSide('right'), 'right')
  assert.equal(normalizeRailSide('off'), 'off')
  for (const bad of [null, undefined, '', 'RIGHT', 'top', 0, {}, []]) {
    assert.equal(normalizeRailSide(bad), 'right', 'bad=' + JSON.stringify(bad))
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

t('16 数组里有 null 成员：不被当成 pos 0', () => {
  // 旧写法 Number(list[mid] && list[mid].pos) → null 变 0，滚到第一条之前也会报「第 0 条」
  assert.equal(activeIndex([null, { pos: 10 }], 5), -1)
  assert.equal(activeIndex([{ pos: 0 }, null, { pos: 30 }], 20), 0)
  assert.equal(activeIndex([{ pos: 0 }, null, { pos: 30 }], 30), 2)
})

// 几何夹具：host 左上角为原点，窗格 100..1500，正文框 200..1400，左右内边距 40 / 30
const GEO = {
  side: 'left',
  hostLeft: 0,
  paneLeft: 100,
  paneRight: 1500,
  contentLeft: 200,
  contentRight: 1400,
  padLeft: 40,
  padRight: 30,
  hasGutter: false,
  railW: 34,
  gap: 6,
  panelW: 252,
}

t('17 首选侧放得下：左 / 右各自成立', () => {
  // 左：200 + 40 - 6 - 34；两侧留白都不足 252 → 面板朝内
  assert.deepEqual(railPlacement(GEO), { side: 'left', x: 200, panelOut: false })
  // 右：1400 - 30 + 6
  assert.deepEqual(railPlacement({ ...GEO, side: 'right' }), { side: 'right', x: 1376, panelOut: false })
})

t('18 首选那侧没空间：自动换边', () => {
  // 窗格左边压到 195，左侧 200 - 6 - 34 = 160 < 197 → 换右
  const g = { ...GEO, side: 'left', paneLeft: 195, padLeft: 0 }
  assert.deepEqual(railPlacement(g), { side: 'right', x: 1376, panelOut: false })
  // 右侧压到 1405，右侧 1376 > 1369 → 换左
  const g2 = { ...GEO, side: 'right', paneRight: 1405 }
  assert.deepEqual(railPlacement(g2), { side: 'left', x: 200, panelOut: false })
})

t('19 两侧都挤不下：null（调用方隐藏）', () => {
  const g = { ...GEO, paneLeft: 195, paneRight: 205, padLeft: 0 }
  assert.equal(railPlacement(g), null)
})

t('20 开了行号装订线：不吃左侧那 40px 内边距', () => {
  // 有行号时 padLeft 记 0，条整体左移 40 —— 那 40px 是装订线，占了会压到行号
  assert.deepEqual(railPlacement({ ...GEO, hasGutter: true }), { side: 'left', x: 160, panelOut: false })
})

t('21 面板朝外判定：留白塞得下面板就朝外（远离正文）', () => {
  // 正文框窄（620..980）时两侧留白都够 252 的面板 → 朝外，钉住也不会压正文
  const wide = { ...GEO, contentLeft: 620, contentRight: 980 }
  assert.equal(railPlacement({ ...wide, side: 'left' }).panelOut, true)
  assert.equal(railPlacement({ ...wide, side: 'right' }).panelOut, true)
  // 夹具默认正文框（200..1400）两侧只剩几十像素 → 退回朝内
  assert.equal(railPlacement(GEO).panelOut, false)
  // 朝外与否不影响条的落点
  assert.equal(railPlacement({ ...wide, side: 'left' }).x, railPlacement({ ...wide, side: 'left', panelW: 0 }).x)
})

t('22 没给面板宽度：不声称能朝外（保守回落朝内）', () => {
  // 老调用 / 单测忘了传 panelW 时，不能因为「0 宽度谁都塞得下」就报成朝外
  const wide = { ...GEO, contentLeft: 620, contentRight: 980, panelW: 0 }
  assert.equal(railPlacement({ ...wide, side: 'left' }).panelOut, false)
  assert.equal(railPlacement({ ...wide, side: 'right' }).panelOut, false)
  // 给了真实宽度、留白也够，才朝外
  assert.equal(railPlacement({ ...wide, panelW: 252, side: 'left' }).panelOut, true)
})

console.log('\n' + (fail ? 'FAILED' : 'OK') + '  ' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
