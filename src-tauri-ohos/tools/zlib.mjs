// The KaiHong 6.1 x86_64 provider crashes in /vendor/lib64/chipsetsdk/libz.so
// while writing a loose Git blob. Build the upstream library locally for both
// OHOS targets. Keep Cargo's shared registry and desktop dependency graph intact.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const version = '1.1.33'
const sha = 'fee3f59f4321dab0c78d828942e7aa09d0bd8ad6e78a501977e6bf3d02938045'
const base = fileURLToPath(new URL('../.deps/', import.meta.url))
const dest = join(base, 'libz-sys')
const name = 'libz-sys-' + version + '.crate'
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')

export function prepareZlib(offline) {
  const stamp = join(dest, '.patched')
  const key = hash(fileURLToPath(import.meta.url))
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === key &&
      existsSync(join(dest, 'src/zlib/deflate.c')) && existsSync(join(dest, 'Cargo.toml'))) return
  mkdirSync(dest, { recursive: true })
  const cache = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'registry/cache')
  const local = join(base, name)
  const archives = [local, ...(existsSync(cache) ? readdirSync(cache).map(d => join(cache, d, name)) : [])]
  let archive = archives.find(path => existsSync(path) && hash(path) === sha)
  if (!archive) {
    if (offline) throw new Error('缺少已校验的离线源码 ' + name)
    execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '3',
      '--max-time', '240', '--output', local, 'https://static.crates.io/crates/libz-sys/' + name])
    if (hash(local) !== sha) throw new Error('Checksum mismatch for ' + name)
    archive = local
  }
  execFileSync('tar', ['-xzf', archive, '-C', dest, '--strip-components=1'])
  const file = join(dest, 'build.rs')
  const source = readFileSync(file, 'utf8')
  const patched = source.replace(' || target.ends_with("-ohos")', '')
    .replace('let want_static = should_link_static();', 'let want_static = target.ends_with("-ohos") || should_link_static();')
  if (patched === source || !patched.includes('let want_static = target.ends_with')) {
    throw new Error('Unexpected zlib build script')
  }
  writeFileSync(file, patched)
  writeFileSync(stamp, key)
}
