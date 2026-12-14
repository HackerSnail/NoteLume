// serialize-scale.test.mjs —— 序列化必须与块数线性（防「粘贴大网页 → 界面卡死」回归）
// 运行：cd src && node tests/serialize-scale.test.mjs
//
// 背景（2026-12-09 实测）：prosemirror-markdown 的 MarkdownSerializerState.atBlank() 是
// `/(^|\n)$/.test(this.out)` —— 对**整条输出串**跑一次正则，而 write() / flushClose() /
// ensureNewLine() 每落一段字都要问它一次，于是整篇序列化成 O(块数 × 输出长度)。
// 粘贴一整张网页进来的文档动辄上万块：实测 1MB markdown 要 8–9 秒（CPU profile：
// atBlank 35% / text 33% / GC 27%），而自动保存每 2 秒就序列化一次 → 主线程永远忙不完，
// 用户看到的就是「整个界面卡死」。修法是 NlSerializerState 里那条 O(1) 覆写。
//
// 本条测试钉两件事：
//   ① 正确性：多块文档序列化出来仍与逐块拼接的期望值逐字相同（覆写不能改语义）
//   ② 规模：块数翻 4 倍，耗时不得翻 16 倍（平方级会红；线性约 4 倍，留足余量到 10 倍）
//
// 时间断言取「比值」而不是绝对值：CI 机器快慢差几倍，比值对同一次运行内的两次测量是稳的。

import assert from 'node:assert'
import { schema, serializeMarkdown } from '../editor-schema.js'

let pass = 0
let fail = 0
function check(name, fn) {
  try {
    fn()
    pass++
    console.log('  ok   ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name)
    console.log('       ' + (e && e.message ? e.message : e))
  }
}

const para = (t) => schema.node('paragraph', null, t ? [schema.text(t)] : [])
function docOf(n) {
  const blocks = []
  for (let i = 0; i < n; i++) blocks.push(para(`第 ${i} 段正文，长度接近真实笔记里的一句话，用来把输出串堆到一定体量。`))
  return schema.node('doc', null, blocks)
}

console.log('正确性')
check('多块文档写出与逐块拼接逐字一致（覆写没改语义）', () => {
  const n = 50
  const md = serializeMarkdown(docOf(n))
  const want = Array.from({ length: n }, (_, i) => `第 ${i} 段正文，长度接近真实笔记里的一句话，用来把输出串堆到一定体量。`).join('\n\n')
  assert.equal(md, want)
})
check('块之间恰好一个空行（atBlank 语义没变）', () => {
  const md = serializeMarkdown(docOf(3))
  assert.equal(md.split('\n').length, 5, '三段之间两个空行：3 行正文 + 2 空行')
  assert.ok(!/\n\n\n/.test(md), '不该出现连续两个空行')
})

console.log('规模')
check('块数翻 8 倍，序列化耗时不得翻 20 倍以上（平方级会是 64 倍）', () => {
  const time = (n) => {
    const doc = docOf(n)
    const t0 = performance.now()
    serializeMarkdown(doc)
    return performance.now() - t0
  }
  time(600) // 预热：让 JIT 与内联先落定，免得把编译器热身算进比值
  const small = Math.max(time(1200), 0.5)
  const big = time(9600)
  const ratio = big / small
  console.log(`       t1200=${small.toFixed(1)}ms  t9600=${big.toFixed(1)}ms  比值=${ratio.toFixed(1)}（线性≈8，平方≈64）`)
  assert.ok(ratio < 20, `块数翻 8 倍耗时翻了 ${ratio.toFixed(1)} 倍，像是回到了 O(n²)`)
})

console.log(`\n${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
