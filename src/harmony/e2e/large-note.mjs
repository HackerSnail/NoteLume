// Deterministic UTF-8 fixture for the device and browser round-trip checks.
export function mixedNote() {
  const start = [
    '\uFEFF---', 'title: 山野记录', '---', '# 山野记录', '',
    '沿河向北，经过**木桥**后右转。[[沿途|路线图]] #trip', '',
    '* [x] 装好水壶', '* [ ] 检查车灯', '',
    '| 地点 | 时间 |', '| :--- | ---: |', '| 河岸 | 08:30 |', '| 山口 | 09:45 |', '',
    '~~~js', 'const next = "山口"', '~~~', '',
    '![路标](./assets/sign.png)', '', '## 行程', '',
  ].join('\r\n')
  const end = '\r\n\r\n## 返程\r\n\r\n最后一段记录。⛰️\r\n'
  const paragraph = '石阶沿着山脊向上，树荫中可以看到远处的河湾。过第二座桥，沿古道往西走。'.repeat(5) + '\r\n\r\n'
  const bytes = 1024 * 1024 - Buffer.byteLength(start + end)
  const unit = Buffer.byteLength(paragraph)
  return start + paragraph.repeat(Math.floor(bytes / unit)) + 'x'.repeat(bytes % unit) + end
}

// Over the editor's 2 Mi UTF-16 threshold, below the vault's 8 MiB byte limit.
// Keep this function standalone so the browser fixture can generate the same file.
export function scrollNote() {
  const paragraph = '沿河向北经过木桥后右转。'.repeat(22)
  const rows = Array.from({length:8192}, (_, i) => '第 '+i+' 段 '+paragraph)
  return ['旅程起点', ...rows, '旅程终点'].join('\n\n') + '\n'
}
