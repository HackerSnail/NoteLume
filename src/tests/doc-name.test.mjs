// doc-name.test.mjs —— 新建文档「按首行一级标题取名」的口径
// 运行：cd src && node tests/doc-name.test.mjs
//
// 背景（群里 艺 的反馈）：新建 md 时不先问名字，写正文之后保存，希望文件名自动取首行一级标题，
// 遇到文件名不支持的字符就删掉；检测不到标题就还按默认名，让用户手输。
// 这里钉住「认哪个标题、怎么清洗、什么时候才允许改名」三件事。

import assert from 'node:assert'
import { firstHeading, sanitizeFileName, suggestFileName, isDefaultDocName } from '../doc-name.js'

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

console.log('firstHeading：认哪个标题')
check('第一行就是 H1', () => {
  assert.equal(firstHeading('# 会议记录\n\n正文'), '会议记录')
})
check('前面有普通段落，仍取后面的 H1', () => {
  assert.equal(firstHeading('随手写的\n\n# 标题在这\n\n## 二级不算'), '标题在这')
})
check('跳过 frontmatter（YAML 里的 # 是注释）', () => {
  assert.equal(firstHeading('---\ntitle: x\n# 不是标题\n---\n# 真标题\n'), '真标题')
})
check('跳过围栏代码块里的 # 注释', () => {
  assert.equal(firstHeading('```bash\n# 这是注释\n```\n# 真标题\n'), '真标题')
})
check('围栏用 ~~~ 也照样跳过', () => {
  assert.equal(firstHeading('~~~\n# 注释\n~~~\n# 真标题\n'), '真标题')
})
check('没有 H1 → 空串（只有 H2 不算）', () => {
  assert.equal(firstHeading('## 二级标题\n正文'), '')
})
check('没有标题 → 空串', () => {
  assert.equal(firstHeading('只有正文，没有标题'), '')
})
check('#标签 不算标题（# 后必须跟空白）', () => {
  assert.equal(firstHeading('#标签 随手记'), '')
})
check('收尾的闭合 # 去掉', () => {
  assert.equal(firstHeading('## 不算\n# 标题 ##'), '标题')
})
check('空文档 / null → 空串', () => {
  assert.equal(firstHeading(''), '')
  assert.equal(firstHeading(null), '')
})

console.log('sanitizeFileName：清洗')
check('Windows 禁用字符直接删掉（半角冒号也算）', () => {
  assert.equal(sanitizeFileName('报告:2026/12|草稿<1>?'), '报告202612草稿1')
})
check('冒号删掉，中文全角冒号保留', () => {
  assert.equal(sanitizeFileName('周报：第 3 周'), '周报：第 3 周')
})
check('行内代码剥壳', () => {
  assert.equal(sanitizeFileName('修 `find_item` 崩溃'), '修 find_item 崩溃')
})
check('链接留文字、图片整个丢掉', () => {
  assert.equal(sanitizeFileName('[设计稿](https://x.com/a) 与 ![](img/a.png)'), '设计稿 与')
})
check('双链留别名', () => {
  assert.equal(sanitizeFileName('见 [[目标笔记|笔记]]'), '见 笔记')
  assert.equal(sanitizeFileName('见 [[目标笔记]]'), '见 目标笔记')
})
check('加粗 / 行内 HTML / 公式定界符剥掉', () => {
  assert.equal(sanitizeFileName('**重点**<br>$x^2$ 推导'), '重点x^2 推导')
})
check('单个下划线保留，公式里的反斜杠按非法字符删掉', () => {
  // `\lim_{x\to 0}`：`_` 没有配对不算强调标记，原样留着；`\` 是文件名非法字符，只能删
  assert.equal(sanitizeFileName('极限 \\lim_{x\\to 0}'), '极限 lim_{xto 0}')
})
check('反斜杠转义还原', () => {
  assert.equal(sanitizeFileName('\\[草稿\\] 说明'), '[草稿] 说明')
})
check('连续空格压成一个、首尾空白去掉', () => {
  assert.equal(sanitizeFileName('  多   空格  '), '多 空格')
})
check('结尾的点去掉（Windows 会静默吃点）', () => {
  assert.equal(sanitizeFileName('标题...'), '标题')
})
check('全是非法字符 → 空串', () => {
  assert.equal(sanitizeFileName('///:::???'), '')
  assert.equal(sanitizeFileName('   '), '')
})
check('超长截断到 80 字', () => {
  assert.equal(sanitizeFileName('あ'.repeat(200)).length, 80)
})
check('Windows 设备名加前缀', () => {
  assert.equal(sanitizeFileName('CON'), '_CON')
  assert.equal(sanitizeFileName('con'), '_con')
})

console.log('suggestFileName：整条链路')
check('有 H1 → 标题.md', () => {
  assert.equal(suggestFileName('# 项目周报\n\n本周…', '未命名-20261202-140130.md'), '项目周报.md')
})
check('没有 H1 → 原样返回默认名', () => {
  assert.equal(suggestFileName('只有正文', '未命名-20261202-140130.md'), '未命名-20261202-140130.md')
})
check('标题全是非法字符 → 也回默认名（不产生 ".md" 这种空名）', () => {
  assert.equal(suggestFileName('# ///', '未命名.md'), '未命名.md')
})
check('标题带路径分隔符 → 不会意外生成子目录', () => {
  assert.equal(suggestFileName('# a/b\\c', '未命名.md'), 'abc.md')
})

console.log('isDefaultDocName：只有默认名才允许自动改名')
check('中文默认名（带时间戳）', () => {
  assert.equal(isDefaultDocName('未命名-20261202-140130.md', '未命名'), true)
})
check('中文默认名（不带时间戳）', () => {
  assert.equal(isDefaultDocName('未命名.md', '未命名'), true)
})
check('用户自己起的名字不动', () => {
  assert.equal(isDefaultDocName('项目周报.md', '未命名'), false)
})
check('长得像默认名的名字不算（未命名草稿）', () => {
  assert.equal(isDefaultDocName('未命名草稿.md', '未命名'), false)
})
check('切过语言的老文件也认（untitled / unbenannt / sans titre）', () => {
  assert.equal(isDefaultDocName('untitled-20260101-010101.md', '未命名'), true)
  assert.equal(isDefaultDocName('unbenannt.md', '未命名'), true)
  assert.equal(isDefaultDocName('sans-titre.md', '未命名'), true)
})
check('当前语言词由调用方传入时以它为准', () => {
  assert.equal(isDefaultDocName('sans titre.md', 'sans titre'), true)
})

console.log(`\n${pass} 通过 / ${fail} 失败`)
if (fail) process.exit(1)
