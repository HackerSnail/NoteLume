import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fitsNote, preserveParagraphSpaces } from '../markdown.js'

test('the note byte limit includes CJK, emoji, BOM and restored CRLF without expanding a large repeat', () => {
  const size = 8 * 1024 * 1024
  const format = { bom:true, eol:'\r\n' }
  const text = 'a'.repeat(size - 12) + '山⛰\n!'
  assert.equal(fitsNote(text, format), true)
  assert.equal(fitsNote(text+'x', format), false)
  assert.equal(fitsNote(text+'x', {bom:true, eol:'\n'}), true)
  assert.equal(fitsNote(text.replace('\n','\r\n'), format), true)
  assert.equal(fitsNote('🍃', null, size / 4), true)
  assert.equal(fitsNote('🍃', {bom:true}, size / 4), false)
  assert.equal(fitsNote('山'.repeat(1000), null, size), false)
})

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
