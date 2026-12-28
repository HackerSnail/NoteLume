import { test } from 'node:test'
import assert from 'node:assert/strict'
import { preserveParagraphSpaces } from '../markdown.js'

test('editing one paragraph leaves the lone end spaces of 2175 unchanged paragraphs intact', () => {
  const paragraphs = Array.from({ length: 2175 }, (_, n) => '第 ' + n + ' 段 · A quiet afternoon. ')
  const before = ['# 题目', '开头', ...paragraphs].join('\n\n') + '\n'
  const after = ['# 题目', '新开头', ...paragraphs.map(p => p.trimEnd())].join('\n\n')
  assert.equal(preserveParagraphSpaces(before, after), before.replace('开头', '新开头').slice(0, -1))
  assert.equal(preserveParagraphSpaces(before, after + '\n'), before.replace('开头', '新开头'))
})

test('edited paragraphs, hard breaks, fences and changing paragraph counts are left to the serializer', () => {
  for (const [before, after] of [
    ['旧段落 \n\n末段', '新段落\n\n末段'],
    ['第一行  \n第二行', '第一行\n第二行'],
    ['A  \n\nB', 'A\n\nB'], ['A \n\nB', 'A\n\nB\n\nC'],
    ['~~~\n\nA \n\n~~~', '~~~\n\nA\n\n~~~'],
    ['<div>\n\nA \n\n</div>', '<div>\n\nA\n\n</div>'],
  ]) assert.equal(preserveParagraphSpaces(before, after), after)
})
