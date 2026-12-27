// Reproduce the community image's dependency overlay without changing desktop Cargo.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const base = fileURLToPath(new URL('../.deps/', import.meta.url))
const sources = JSON.parse(readFileSync(new URL('sources.json', import.meta.url), 'utf8'))

function extract(name, [repo, rev, sha], offline) {
  const dir = join(base, name)
  const cache = join(base, name + '.tar.gz')
  const valid = () => existsSync(cache) && createHash('sha256').update(readFileSync(cache)).digest('hex') === sha
  if (!valid()) {
    if (offline) throw new Error('离线源码缓存缺失或校验失败 ' + cache)
    console.log('Downloading', repo, rev)
    execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '3',
      '--connect-timeout', '20', '--max-time', '600', '--output', cache,
      'https://codeload.github.com/' + repo + '/tar.gz/' + rev], { stdio: 'inherit' })
    if (!valid()) throw new Error('Source archive checksum mismatch for ' + repo)
  }
  mkdirSync(dir, { recursive: true })
  // Windows generally cannot materialize the package's symlink. Copy the license instead.
  const links = name === 'ability' ? ['package/LICENSE'] : name === 'schemars'
    ? ['schemars/LICENSE', 'schemars/README.md', 'schemars_derive/LICENSE', 'schemars_derive/README.md'] : []
  const opts = links.map(link => '--exclude=*/' + link)
  execFileSync('tar', ['-xzf', cache, '-C', dir, '--strip-components=1', ...opts], { stdio: 'inherit' })
  for (const link of links) copyFileSync(join(dir, link.split('/')[1]), join(dir, link))
}

function patch(file, pattern, replacement) {
  const path = join(base, file)
  const original = readFileSync(path, 'utf8')
  const result = original.replace(pattern, replacement)
  if (result === original) throw new Error('Unexpected source layout in ' + file)
  writeFileSync(path, result)
}

export function prepareSources({ cli = false, offline = false } = {}) {
  mkdirSync(base, { recursive: true })
  const required = Object.entries(sources).filter(([name]) => cli || !['cargo-mobile2', 'schemars'].includes(name))
  const stamp = join(base, cli ? '.cli-sources' : '.sources')
  const key = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url)))
    .update(JSON.stringify(sources)).digest('hex')
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === key &&
    required.every(([name]) => existsSync(join(base, name, 'Cargo.toml')))) return
  for (const [name, source] of required) extract(name, source, offline)
  // All native crates and the packaged HAR must share the same Ability revision.
  for (const file of ['tauri/crates/tauri', 'tauri/crates/tauri-runtime', 'wry', 'tao']) {
    const up = file.startsWith('tauri/') ? '../../../' : '../'
    patch(file + '/Cargo.toml', /^(openharmony-ability(-derive)?) = \{ git = "[^"]+"(?:, rev = "[^"]+")?/gm,
      (_, pkg, derive) => pkg + ' = { path = "' + up + 'ability/crates/' + (derive ? 'derive' : 'ability') + '"')
  }
  patch('ability/Cargo.toml', /^ohos-web-binding = .*$/m,
    'ohos-web-binding = { path = "../bindings/crates/web" }')
  if (cli) {
    patch('tauri/Cargo.toml', /^(wry|tao|cargo-mobile2|schemars_derive) = \{ git = .+$/gm,
      (_, pkg) => pkg + ' = { path = "../' + (pkg === 'schemars_derive' ? 'schemars/schemars_derive' : pkg) + '" }')
  }
  writeFileSync(stamp, key)
  if (cli) writeFileSync(join(base, '.sources'), key)
}
