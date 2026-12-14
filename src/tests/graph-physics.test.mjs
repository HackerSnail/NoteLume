// graph-physics.test.mjs —— 图谱布局的纯计算：与改动前的 O(n²) 实现逐节点对拍 + 帧预算
// 运行：cd src && node tests/graph-physics.test.mjs
//
// 背景（2026-12-14 迁移调研的 P0 项）：graph-view.js 的 tick() 里斥力是 O(n²) 双重循环，
// 实测 800 节点 1 tick ≈ 3.3–4.7ms、预热每帧 5 次 = 23ms/帧（超帧预算），累计 7.4 秒掉帧。
// 本次改动做了两件事，两件都得钉住：
//   ① 物理搬进 graph-physics.js 并改用 TypedArray —— **算式、顺序、300px 截断全都照抄**，
//      所以这里把改动前那份 tick() 原样抄成参考实现逐步对拍（浮点求和顺序相同 ⇒ 应当逐位一致）
//   ② 每帧步数由 stepsForFrame() 按实测耗时压进预算（原来是写死的 5）
//
// 钉住的几件事：
//   · 力场等价（40 / 200 / 紧密 三种布局，多步累积后仍一致）
//   · 300px 截断的边界语义（恰好 300px 不剪、超一点就剪）
//   · fixed 节点：自己速度被清零、但照样对别人施力（拖拽时靠这条把图"钉"住）
//   · 帧预算：stepsForFrame 在「还没量到耗时 / 很快 / 很慢」三种情况下的取值
//   · 退化输入不炸：0 点、1 点、无边、两点完全重合（抖动分支不得产生 NaN）

import assert from 'node:assert'
import { createLayout, stepsForFrame } from '../graph-physics.js'

let pass = 0
let fail = 0
function check(name, fn) {
  try {
    fn()
    pass++
    console.log('  ok   ' + name)
  } catch (e) {
    fail++
    console.log('  FAIL ' + name + '\n       ' + ((e && e.message) || e))
  }
}

// 与 graph-view.js 的 CFG 同值（那份 CFG 还含缩放等 UI 常量，物理只用这六个）
const CFG = {
  REPULSION: 3200,
  SPRING_LENGTH: 90,
  SPRING_K: 0.05,
  CENTER_K: 0.006,
  DAMPING: 0.86,
  MAX_V: 12,
}

// ---------------------------------------------------------------------------
// 参考实现：改动前 graph-view.js 的 tick()，逐字照抄（只把 CFG 换成上面的常量对象）。
// 这是本次重构的"负向对照"：它必须与新实现给出同一个力场。
// ---------------------------------------------------------------------------
function referenceTick(nodes, edges, cfg, rand = Math.random) {
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]
      let dx = b.x - a.x, dy = b.y - a.y
      let d2 = dx * dx + dy * dy
      if (d2 < 1) { dx = (rand() - 0.5); dy = (rand() - 0.5); d2 = 1 }
      if (d2 > 90000) continue      // 300px 外忽略
      const f = cfg.REPULSION / d2
      const d = Math.sqrt(d2)
      const fx = (dx / d) * f, fy = (dy / d) * f
      if (!a.fixed) { a.vx -= fx; a.vy -= fy }
      if (!b.fixed) { b.vx += fx; b.vy += fy }
    }
  }
  for (const e of edges) {
    const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y
    const d = Math.sqrt(dx * dx + dy * dy) || 1
    const target = cfg.SPRING_LENGTH - Math.min(20, (e.w - 1) * 6)
    const f = (d - target) * cfg.SPRING_K
    const fx = (dx / d) * f, fy = (dy / d) * f
    if (!e.a.fixed) { e.a.vx += fx; e.a.vy += fy }
    if (!e.b.fixed) { e.b.vx -= fx; e.b.vy -= fy }
  }
  let ke = 0
  for (const n of nodes) {
    if (n.fixed) { n.vx = 0; n.vy = 0; continue }
    n.vx -= n.x * cfg.CENTER_K
    n.vy -= n.y * cfg.CENTER_K
    n.vx *= cfg.DAMPING; n.vy *= cfg.DAMPING
    n.vx = Math.max(-cfg.MAX_V, Math.min(cfg.MAX_V, n.vx))
    n.vy = Math.max(-cfg.MAX_V, Math.min(cfg.MAX_V, n.vy))
    n.x += n.vx; n.y += n.vy
    ke += n.vx * n.vx + n.vy * n.vy
  }
  return Math.min(1, ke / Math.max(1, nodes.length))
}

/** 随机图夹具：spread = 初始方框边长（graph-view 真实初值是 400）；minSep 避开重合点 */
function makeGraph(n, { seed = 42, spread = 400, edgeRatio = 1.4, minSep = 0 } = {}) {
  let s = seed
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const nodes = []
  for (let i = 0; i < n; i++) {
    let x = 0
    let y = 0
    for (let tries = 0; tries < 40; tries++) {
      x = (rnd() - 0.5) * spread
      y = (rnd() - 0.5) * spread
      if (!minSep) break
      let ok = true
      for (const o of nodes) {
        if ((o.x - x) ** 2 + (o.y - y) ** 2 < minSep * minSep) { ok = false; break }
      }
      if (ok) break
    }
    nodes.push({ id: 'n' + i, x, y, vx: 0, vy: 0, fixed: false })
  }
  const edges = []
  for (let i = 0; i < Math.floor(n * edgeRatio); i++) {
    const a = nodes[Math.floor(rnd() * n)]
    const b = nodes[Math.floor(rnd() * n)]
    if (a !== b) edges.push({ a, b, w: 1 + Math.floor(rnd() * 3) })
  }
  return { nodes, edges }
}

function cloneGraph(g) {
  const nodes = g.nodes.map((n) => ({ ...n }))
  const edges = g.edges.map((e) => ({ a: nodes[g.nodes.indexOf(e.a)], b: nodes[g.nodes.indexOf(e.b)], w: e.w }))
  return { nodes, edges }
}

/** 确定性 RNG：对拍时两边必须注入**同一个序列** —— 夹具里有重合点时两边都会调 rand()，
 *  用 Math.random 就会各抖一个不同的方向，误差是随机造成的、不是实现差异 */
function makeRng(seed) {
  let s = seed
  return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
}

/** 逐步对拍：返回最大相对误差（位置与速度分量，含 alpha） */
function compare(steps, n, opts) {
  const ref = cloneGraph(makeGraph(n, opts))
  const got = cloneGraph(makeGraph(n, opts))
  const randRef = makeRng(99)
  const layout = createLayout(got.nodes, got.edges, CFG, { rand: makeRng(99) })
  let worst = 0
  for (let k = 0; k < steps; k++) {
    const alphaRef = referenceTick(ref.nodes, ref.edges, CFG, randRef)
    const alphaGot = layout.step().alpha
    worst = Math.max(worst, Math.abs(alphaRef - alphaGot) / Math.max(1, Math.abs(alphaRef)))
    for (let i = 0; i < n; i++) {
      for (const key of ['x', 'y', 'vx', 'vy']) {
        const a = ref.nodes[i][key]
        const b = got.nodes[i][key]
        worst = Math.max(worst, Math.abs(a - b) / Math.max(1, Math.abs(a)))
      }
    }
  }
  return worst
}

console.log('力场等价（与改动前的 O(n²) 实现逐步对拍）')
check('40 节点 · 20 步：逐节点相对误差 < 1e-12', () => {
  const err = compare(20, 40, { seed: 7, minSep: 2 })
  console.log(`       最大相对误差 = ${err.toExponential(3)}`)
  assert.ok(err < 1e-12, '误差过大：' + err)
})
check('200 节点 · 10 步（点对更多，累计误差更容易暴露）', () => {
  const err = compare(10, 200, { seed: 11, minSep: 2 })
  console.log(`       最大相对误差 = ${err.toExponential(3)}`)
  assert.ok(err < 1e-12, '误差过大：' + err)
})
check('紧密布局（±60 方框：全部点对都在 300px 内，剪枝分支不参与）', () => {
  const err = compare(10, 120, { seed: 13, spread: 120, minSep: 1 })
  console.log(`       最大相对误差 = ${err.toExponential(3)}`)
  assert.ok(err < 1e-12, '误差过大：' + err)
})

console.log('300px 截断的边界语义')
check('恰好 300px 的点对**不**被跳过（原来是 d2 > 90000 才 continue）', () => {
  const nodes = [
    { x: 0, y: 0, vx: 0, vy: 0, fixed: false },
    { x: 300, y: 0, vx: 0, vy: 0, fixed: false },
  ]
  const ref = nodes.map((n) => ({ ...n }))
  const r = createLayout(nodes, [], CFG, { stats: true }).step()
  referenceTick(ref, [], CFG)
  assert.equal(r.pairs, 1, '恰好 300px 应算一对：' + r.pairs)
  // 注意：x=300 那点受向心力（CENTER_K·x）比斥力大得多，vx 会是负的 —— 所以拿参考实现比，
  // 不断言符号
  assert.equal(nodes[1].vx, ref[1].vx, '与参考实现一致')
  assert.equal(nodes[0].vx, ref[0].vx)
})
check('超过 300px 一点就被跳过', () => {
  const nodes = [
    { x: 0, y: 0, vx: 0, vy: 0, fixed: false },
    { x: 300.5, y: 0, vx: 0, vy: 0, fixed: false },
  ]
  const r = createLayout(nodes, [], CFG, { stats: true }).step()
  assert.equal(r.pairs, 0, '不该算：' + r.pairs)
  assert.equal(nodes[0].vx, 0, '没有被推动')
})
check('pairs 统计的就是 300px 内的点对数（与暴力计数一致）', () => {
  const g = makeGraph(300, { seed: 21, spread: 1000, minSep: 2 })
  let want = 0
  for (let i = 0; i < g.nodes.length; i++) {
    for (let j = i + 1; j < g.nodes.length; j++) {
      const dx = g.nodes[j].x - g.nodes[i].x
      const dy = g.nodes[j].y - g.nodes[i].y
      if (dx * dx + dy * dy <= 90000) want++
    }
  }
  const r = createLayout(g.nodes, g.edges, CFG, { stats: true }).step()
  assert.equal(r.pairs, want, `统计口径不一致：${r.pairs} vs ${want}`)
})

console.log('fixed 语义（拖拽时把节点钉住）')
check('固定的点速度被清零、位置不动，但照样对别人施力', () => {
  const nodes = [
    { x: 0, y: 0, vx: 5, vy: 5, fixed: true },
    { x: 40, y: 0, vx: 0, vy: 0, fixed: false },
  ]
  createLayout(nodes, [], CFG).step()
  assert.equal(nodes[0].vx, 0, '固定点速度清零')
  assert.equal(nodes[0].vy, 0)
  assert.equal(nodes[0].x, 0, '固定点位置不动')
  assert.ok(nodes[1].vx > 0, '活动点被固定点推开：' + nodes[1].vx)
})

console.log('帧预算（原来是写死的每帧 5 步）')
check('还没量到耗时（首帧）→ 用满上限，保持原来的加速收敛', () => {
  assert.equal(stepsForFrame(0, 8, 5), 5)
  assert.equal(stepsForFrame(NaN, 8, 5), 5)
  assert.equal(stepsForFrame(undefined, 8, 5), 5)
})
check('单步 1ms / 预算 8ms → 5 步（小图仍按上限跑）', () => {
  assert.equal(stepsForFrame(1, 8, 5), 5)
})
check('单步 3ms → 2 步；单步 20ms → 至少 1 步（再慢也得往前走）', () => {
  assert.equal(stepsForFrame(3, 8, 5), 2)
  assert.equal(stepsForFrame(20, 8, 5), 1)
})
check('下限可调：单步 6ms 且下限 2 → 2', () => {
  assert.equal(stepsForFrame(6, 8, 5, 2), 2)
})

console.log('性能对照（同一份图：模块化后的 step 与原实现）')
check('800 节点：单步耗时与原来持平（±15% 以内都算噪声，实测值打印出来看）', () => {
  const gNew = makeGraph(800, { seed: 3, minSep: 2 })
  const gOld = cloneGraph(makeGraph(800, { seed: 3, minSep: 2 }))
  const layout = createLayout(gNew.nodes, gNew.edges, CFG)
  layout.step()
  referenceTick(gOld.nodes, gOld.edges, CFG)
  const TICKS = 30
  // 交替跑三轮取各自的**最小值**：单轮测量受 JIT 与 GC 影响太大，先后顺序会偏袒一方
  let bestNew = Infinity
  let bestOld = Infinity
  for (let round = 0; round < 3; round++) {
    let t0 = performance.now()
    for (let i = 0; i < TICKS; i++) layout.step()
    bestNew = Math.min(bestNew, (performance.now() - t0) / TICKS)
    t0 = performance.now()
    for (let i = 0; i < TICKS; i++) referenceTick(gOld.nodes, gOld.edges, CFG)
    bestOld = Math.min(bestOld, (performance.now() - t0) / TICKS)
  }
  console.log(`       step ${bestNew.toFixed(2)} ms/tick（最好一轮）  ·  原实现 ${bestOld.toFixed(2)} ms/tick  ·  比值 ${(bestOld / bestNew).toFixed(2)}×`)
  console.log(`       改前每帧固定 5 步 = ${(bestOld * 5).toFixed(1)} ms/帧（超 16.7ms 预算）`)
  console.log(`       改后按预算 11ms  = ${(bestNew * stepsForFrame(bestNew, 11, 5)).toFixed(1)} ms/帧（${stepsForFrame(bestNew, 11, 5)} 步）`)
  assert.ok(bestNew <= bestOld * 1.15, `比原实现慢了：${bestNew} vs ${bestOld}`)
})

console.log('退化输入与确定性')
check('0 点 / 1 点 / 无边不炸', () => {
  assert.deepEqual(createLayout([], [], CFG).step(), { alpha: 0, pairs: 0 })
  const one = [{ x: 5, y: -5, vx: 0, vy: 0, fixed: false }]
  const r = createLayout(one, [], CFG).step()
  assert.ok(Number.isFinite(r.alpha) && Number.isFinite(one[0].x), '单点应有限')
  const two = [{ x: 0, y: 0, vx: 0, vy: 0 }, { x: 100, y: 0, vx: 0, vy: 0 }]
  assert.equal(createLayout(two, [], CFG, { stats: true }).step().pairs, 1, '两点无边仍互斥')
})
check('两点完全重合：抖动分支不产生 NaN / Infinity', () => {
  const nodes = [
    { x: 7, y: 7, vx: 0, vy: 0, fixed: false },
    { x: 7, y: 7, vx: 0, vy: 0, fixed: false },
  ]
  const r = createLayout(nodes, [], CFG).step()
  for (const n of nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.vx) && Number.isFinite(n.vy),
      '出现非有限值：' + JSON.stringify(n))
  }
  assert.ok(Number.isFinite(r.alpha))
})
check('注入 rand 后两次跑结果完全一致（可复现）', () => {
  const run = () => {
    const g = makeGraph(120, { seed: 5, minSep: 2 })
    let s = 99
    const rand = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
    const layout = createLayout(g.nodes, g.edges, CFG, { rand })
    for (let i = 0; i < 5; i++) layout.step()
    return g.nodes.map((n) => [n.x, n.y, n.vx, n.vy])
  }
  assert.deepEqual(run(), run())
})
check('节点被外部移动（拖拽）后，下一步从新位置接着算', () => {
  const g = makeGraph(50, { seed: 8, minSep: 2 })
  const layout = createLayout(g.nodes, g.edges, CFG)
  layout.step()
  g.nodes[0].x = 500
  g.nodes[0].y = 500
  g.nodes[0].fixed = true
  layout.step()
  assert.equal(g.nodes[0].x, 500, '固定的点保持被拖到的位置')
  assert.equal(g.nodes[0].y, 500)
})

console.log(`\n${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
