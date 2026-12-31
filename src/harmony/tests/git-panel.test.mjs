import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

test('local-only Git shows branch, history and commit controls without requesting remote actions', async () => {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost/' })
  globalThis.window = dom.window
  globalThis.document = window.document
  globalThis.localStorage = window.localStorage
  const calls = []
  window.__TAURI_INTERNALS__ = {
    async invoke(cmd) {
      calls.push(cmd)
      if (cmd === 'git_open') return { isRepo: true, branch: 'main', repoPath: '/qa' }
      if (cmd === 'git_status') return [{ kind: 'new', path: '测试.md' }]
      if (cmd === 'git_log') return [{ id: 'a', summary: 'start', authorName: 'QA', parents: [], time: 10 }]
      if (cmd === 'git_r_merge_state') return false
      throw new Error(cmd)
    },
  }
  const { createGitPanel } = await import('../../git-panel.js')
  const rootEl = document.querySelector('main')
  const panel = createGitPanel({ rootEl, remote: false, getVaultRoot: () => '/qa', escapeHtml: String, setStatus() {} })
  await panel.refresh()
  assert.ok(rootEl.querySelector('.nl-git-commit-btn'))
  assert.equal(rootEl.querySelector('.nl-git-path').textContent, '测试.md')
  assert.equal(rootEl.querySelector('.nl-git-branch-pill').textContent, 'main')
  assert.equal(rootEl.querySelectorAll('.nl-git-graph-bar button').length, 2)
  assert.deepEqual(calls, ['git_open', 'git_status', 'git_log', 'git_r_merge_state'])
  dom.window.close()
})
