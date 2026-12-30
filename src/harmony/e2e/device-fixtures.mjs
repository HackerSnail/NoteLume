// Generate a fresh set of disposable picker fixtures. Never write into an
// existing vault. File transfer and device selection are deliberately separate.
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { notebookSample } from './notebook-sample.mjs'
import { mixedNote, scrollNote } from './large-note.mjs'

const dir = resolve('tmp/ohos-testdata')
mkdirSync(dir, {recursive:true})
const base = mkdtempSync(join(dir, 'device-'))
function add(name, text) {
  const path = join(base, name)
  mkdirSync(dirname(path), {recursive:true})
  writeFileSync(path, text, {flag:'wx'})
}
for (const count of [200,500]) {
  for (const doc of notebookSample(count)) add('IndexLab-'+count+'/'+doc.name, doc.text)
}
add('MixedQA/Trail.md', mixedNote())
add('MixedQA/LongTrail.md', scrollNote())
mkdirSync(join(base,'MixedQA/assets'))
copyFileSync(new URL('./trail-sign.png', import.meta.url),join(base,'MixedQA/assets/sign.png'))
console.log(base)
