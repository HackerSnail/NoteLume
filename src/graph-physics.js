// graph-physics.js —— 知识图谱力导向布局的纯计算部分（不碰 DOM / Canvas，可 Node 单测与基准）
//
// 为什么要拆（2026-12-14 迁移调研的 P0 项）：graph-view.js 的 tick() 里斥力是 O(n²) 双重循环，
// 实测 800 节点 **1 tick ≈ 5.4ms**、预热阶段每帧 5 次 → **27ms/帧**（帧预算 16.7ms），
// 开图的头 1.5 秒掉到 ~40fps。拆成纯模块后能直接单测（此前图谱物理一条测试都没有），
// 也让「每帧跑几步」从写死的 5 变成按实测耗时算（见 stepsForFrame）。
//
// 两条试过又否掉的方案（都实测过，理由写在这儿免得后人重复踩）：
//   · 四叉树 + 截断剪枝（精确，非 Barnes–Hut 近似）：图收敛后半径约 680px、300px 截断下只剩
//     22% 点对要算，但「建树 + 遍历格子」比「双重循环里跳过那 78%」更贵 —— 每 tick 3.7ms vs
//     3.3ms（0.72–0.94×）。根因是节点数被**设计上限锁在 800**（graph-view.js 的
//     MAX_DYNAMIC_NODES）：n²/2 = 32 万次循环在 JS 里只有几毫秒，这个规模下渐进复杂度不是
//     主要矛盾，"每帧做几遍" 才是。
//   · 节点状态搬进 TypedArray：5.77ms vs 原来的 5.44ms（0.94×）—— V8 对单态对象属性访问优化
//     很好，多出来的每步读写拷贝反而亏。所以这里**照抄原来的对象访问**，性能与改前一致。
// 也因此不迁 Rust：Tauri 的同步命令跑在调用线程（WebView 主线程）上，同步 invoke 迁过去照样
// 占着主线程、只是换个语言写循环；要真挪出主线程得用 Worker 或 async 命令 + 事件回传坐标批量，
// 而拖拽要即时反馈，交互会随之变复杂 —— 在 800 节点、单步 5ms 这个量级上不值。
//
// 等价性由 tests/graph-physics.test.mjs 钉住：把改动前那份 tick() 原样抄成参考实现逐步对拍，
// 当前是**逐位一致**（最大相对误差 0）。

/**
 * 可复用的布局器：构造时把边端点解成下标（边集在一次图谱会话里不变），每步复用同一批
 * 常量，不重建映射。
 *
 * @param {Array<{x:number,y:number,vx:number,vy:number,fixed?:boolean}>} nodes 节点，原地读写
 * @param {Array<{a:object,b:object,w?:number}>} edges 边，端点是 nodes 里的对象引用
 * @param {{REPULSION:number,SPRING_LENGTH:number,SPRING_K:number,CENTER_K:number,DAMPING:number,MAX_V:number}} cfg
 *   物理常量（graph-view.js 的 CFG 直接传进来，两边不各留一份）
 * @param {{rand?: () => number, stats?: boolean}} [opts] rand 只在「两点重合」时用来抖一下，
 *   测试可注入；stats 打开后 step() 会额外回一个 pairs（实际做过力计算的点对数），
 *   仅供测试与基准观察 —— 生产路径默认关，热循环里一个多余的自增都不留
 */
export function createLayout(nodes, edges, cfg, opts = {}) {
  const rand = opts.rand || Math.random
  const wantStats = opts.stats === true
  const list = nodes || []
  const edgeList = edges || []
  const n = list.length

  /** 一步：斥力 → 弹簧 → 向心 + 阻尼 + 位置更新。算式与顺序与改动前逐字相同。 */
  function step() {
    if (n === 0) return { alpha: 0, pairs: 0 }
    // 斥力：n² 但节点数上限 800（约 32 万次），且 300px 外直接跳过
    let pairs = 0
    for (let i = 0; i < n; i++) {
      const a = list[i]
      for (let j = i + 1; j < n; j++) {
        const b = list[j]
        let dx = b.x - a.x, dy = b.y - a.y
        let d2 = dx * dx + dy * dy
        if (d2 < 1) { dx = rand() - 0.5; dy = rand() - 0.5; d2 = 1 }
        if (d2 > 90000) continue      // 300px 外忽略
        if (wantStats) pairs++
        const f = cfg.REPULSION / d2
        const d = Math.sqrt(d2)
        const fx = (dx / d) * f, fy = (dy / d) * f
        if (!a.fixed) { a.vx -= fx; a.vy -= fy }
        if (!b.fixed) { b.vx += fx; b.vy += fy }
      }
    }
    // 弹簧
    for (const e of edgeList) {
      const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y
      const d = Math.sqrt(dx * dx + dy * dy) || 1
      const target = cfg.SPRING_LENGTH - Math.min(20, (e.w - 1) * 6) // 权重高略拉近
      const f = (d - target) * cfg.SPRING_K
      const fx = (dx / d) * f, fy = (dy / d) * f
      if (!e.a.fixed) { e.a.vx += fx; e.a.vy += fy }
      if (!e.b.fixed) { e.b.vx -= fx; e.b.vy -= fy }
    }
    // 向心 + 阻尼 + 位置更新，同时算总动能
    let ke = 0
    for (const nd of list) {
      if (nd.fixed) { nd.vx = 0; nd.vy = 0; continue }
      nd.vx -= nd.x * cfg.CENTER_K
      nd.vy -= nd.y * cfg.CENTER_K
      nd.vx *= cfg.DAMPING; nd.vy *= cfg.DAMPING
      // 速度上限
      nd.vx = Math.max(-cfg.MAX_V, Math.min(cfg.MAX_V, nd.vx))
      nd.vy = Math.max(-cfg.MAX_V, Math.min(cfg.MAX_V, nd.vy))
      nd.x += nd.vx; nd.y += nd.vy
      ke += nd.vx * nd.vx + nd.vy * nd.vy
    }
    return { alpha: Math.min(1, ke / Math.max(1, n)), pairs }
  }

  return { step, nodeCount: n, edgeCount: edgeList.length }
}

/**
 * 按帧预算决定这一步该跑几次迭代（纯函数，可单测）。
 *
 * 为什么需要：预热阶段原来固定「每帧 5 次 tick」，800 节点时一帧 27ms —— 稳定超预算，
 * 开图后头一秒多掉到 ~40fps。改成按实测单步耗时把每帧步数压进预算内：**总迭代次数不变**
 * （收敛到的布局一样），只是摊到更多帧上，帧率回到 60。代价是预热需要更多帧才走完，
 * 期间图是可见可交互的。
 *
 * @param {number} msPerStep 实测单步耗时（view 侧取滑动平均）
 * @param {number} budgetMs 每帧留给物理的预算
 * @param {number} maxSteps 上限（小图时不要太保守，保留原来的 5 步加速收敛）
 * @param {number} minSteps 下限（至少 1：再慢也得往前走）
 */
export function stepsForFrame(msPerStep, budgetMs, maxSteps = 5, minSteps = 1) {
  if (!(msPerStep > 0)) return maxSteps
  const fit = Math.floor(budgetMs / msPerStep)
  if (fit < minSteps) return minSteps
  return Math.min(maxSteps, fit)
}
