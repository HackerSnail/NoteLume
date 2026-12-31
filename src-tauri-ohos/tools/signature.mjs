import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID, X509Certificate } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { ciBundle, kaihongBundle } from './kaihong.mjs'

function testPackage(metadata, unsigned, bundle, api, abi) {
  return metadata?.debug === true && metadata.bundle === bundle &&
    metadata.minApi === api && metadata.targetApi === api &&
    metadata.abis?.length === 1 && metadata.abis[0] === abi &&
    metadata.path === unsigned && metadata.sha256 === createHash('sha256').update(readFileSync(unsigned)).digest('hex')
}

function certificates(path) {
  return readFileSync(path, 'utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)
    .map(pem => new X509Certificate(pem))
}

// Never echo a subprocess command, the device ID, or the key store password.
function diagnostic(error, env) {
  let detail = [error?.stderr, error?.stdout, error?.message]
    .filter(value => typeof value === 'string' && value.trim())
    .join('\n')
  const secrets = [
    env.OHOS_RELEASE_STORE_PASSWORD,
    env.OHOS_RELEASE_KEY_PASSWORD,
    env.OHOS_SDK_TEST_PASSWORD,
    env.OHOS_RELEASE_KEY_ALIAS,
  ].filter(Boolean).sort((a, b) => b.length - a.length)
  for (const secret of secrets) detail = detail.replaceAll(secret, '<redacted>')
  detail = detail
    .replace(/(-keyPwd|-keystorePwd|-storepass)\s+\S+/gi, '$1 <redacted>')
    .replace(/\s+/g, ' ')
    .trim()
  return detail.length > 1600 ? detail.slice(0, 1600) + '…' : detail
}

function javaTool(env, cwd, name, args) {
  try {
    // The DevEco container has Java on PATH but does not always export
    // JAVA_HOME. Keep local DevEco installs working when JAVA_HOME exists,
    // and fall back to the PATH command in CI when it does not.
    const executable = env.JAVA_HOME
      ? join(env.JAVA_HOME, 'bin', process.platform === 'win32' ? name + '.exe' : name)
      : (process.platform === 'win32' ? name + '.exe' : name)
    return execFileSync(executable, args, {
      cwd, encoding: 'utf8', env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    const operation = name === 'java' ? args[2] : 'list'
    const code = error.code || error.status
    const sdk = [error.stdout, error.stderr].join('\n').match(/ERROR: (\d+)/)?.[1]
    if (sdk) console.warn('SDK error ' + sdk)
    const detail = diagnostic(error, env)
    throw new Error(name + ' ' + operation + ' 执行失败 (' + code + ')。' +
      (detail ? '工具输出：' + detail : '请检查调试证书和签名工具配置。'))
  }
}

function signer(env, cwd, operation, ...args) {
  const jar = join(env.OHOS_HOME, 'toolchains/lib/hap-sign-tool.jar')
  const result = javaTool(env, cwd, 'java', ['-jar', jar, operation, ...args])
  if (!result.toLowerCase().includes(operation + ' success')) {
    const detail = diagnostic({ stdout: result }, env)
    throw new Error('HAP ' + operation + ' 失败。' + (detail ? '工具输出：' + detail : ''))
  }
}

export function verifySignature(env, hap) {
  const dir = mkdtempSync(join(tmpdir(), 'notelume-verify-'))
  try {
    const args = ['-inFile', hap, '-outCertChain', 'chain.cer', '-outProfile', 'profile.p7b']
    try {
      signer(env, dir, 'verify-app', ...args, '-outProof', 'proof.bin')
    } catch (error) {
      // API 26's signer requires outProof, while older DevEco SDKs reject the
      // newer option. Retry only for that compatibility error, preserving all
      // real HAP validation failures.
      if (!/param is not trusted|outproof/i.test(error.message)) throw error
      signer(env, dir, 'verify-app', ...args)
    }
    const cert = certificates(join(dir, 'chain.cer')).find(cert => !cert.ca)
    if (!cert || Date.parse(cert.validFrom) > Date.now() || Date.parse(cert.validTo) < Date.now()) {
      throw new Error('应用签名证书无效或已过期。')
    }
    return cert.fingerprint256.replaceAll(':', '').toLowerCase()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Release signing is deliberately done after Hvigor has produced the unsigned
// HAP. This keeps CI independent from DevEco's project-level .sign overlay and
// makes the exact keystore, profile, and certificate files explicit.
export function signHarmonyRelease({ env, dir, unsigned, signed, metadata, storeFile, storePassword, keyAlias, keyPassword, profile, certpath }) {
  if (!metadata || metadata.debug || metadata.bundle !== 'com.huangzhanyi.notelume' ||
      metadata.minApi !== 26 || metadata.targetApi !== 26 || !metadata.abis?.length) {
    throw new Error('只允许为 NoteLume HarmonyOS API 26 发布包签名。')
  }
  const files = {
    storeFile: resolve(storeFile),
    profile: resolve(profile),
    certpath: resolve(certpath),
    unsigned: resolve(unsigned),
    signed: resolve(signed),
  }
  for (const [name, file] of Object.entries(files).filter(([name]) => name !== 'signed')) {
    if (!file || !existsSync(file)) throw new Error(`缺少发布签名文件：${name}`)
  }
  for (const [name, value] of Object.entries({ storePassword, keyAlias, keyPassword })) {
    if (!value) throw new Error(`缺少发布签名配置：${name}`)
  }
  mkdirSync(dir, { recursive: true })
  const options = ['-keyPwd', keyPassword, '-keystorePwd', storePassword, '-keystoreFile', files.storeFile]
  signer(env, dir, 'sign-app', '-keyAlias', keyAlias, '-appCertFile', files.certpath,
    '-profileFile', files.profile, '-inFile', files.unsigned, '-outFile', files.signed,
    '-compatibleVersion', String(metadata.minApi), '-mode', 'localSign',
    '-signAlg', 'SHA256withECDSA', ...options)
  return verifySignature(env, files.signed)
}

// OpenHarmony SDK demo signer, exclusively for an authorized KaiHong test VM.
// This never edits the SDK key store and cannot sign the main app or release builds.
export function signKaihong({ env, dir, unsigned, signed, metadata, udid }) {
  if (!testPackage(metadata, unsigned, kaihongBundle, 23, 'x86_64') ||
      !/^[a-f0-9]{64}$/i.test(udid)) throw new Error('只允许为已授权的开鸿虚拟机签名调试包。')
  const password = env.OHOS_SDK_TEST_PASSWORD
  if (!password) throw new Error('请为当前进程设置 OpenHarmony 示例密钥库的 OHOS_SDK_TEST_PASSWORD。')
  const lib = join(env.OHOS_HOME, 'toolchains/lib')
  const profileCert = join(lib, 'OpenHarmonyProfileDebug.pem')
  const store = join(dir, 'dev.p12')
  const appCert = join(dir, 'app.pem')
  const key = 'notelume-kaihong-dev'
  mkdirSync(dir, { recursive: true })
  if (!existsSync(store)) copyFileSync(join(lib, 'OpenHarmony.p12'), store)
  const options = ['-keyPwd', password, '-keystorePwd', password, '-keystoreFile', store]
  const algorithm = ['-signAlg', 'SHA256withECDSA']
  const sign = ['-mode', 'localSign', ...algorithm, ...options]
  if (!existsSync(appCert)) {
    const chain = certificates(profileCert)
    const root = chain.find(cert => cert.ca && cert.issuer === cert.subject)
    const sub = chain.find(cert => cert.ca && cert.issuer === root.subject && cert.subject !== root.subject)
    writeFileSync(join(dir, 'root.cer'), root.toString())
    writeFileSync(join(dir, 'sub.cer'), sub.toString())
    const keys = javaTool(env, dir, 'keytool', ['-list', '-keystore', store, '-storepass', password])
    if (!keys.includes(key)) signer(env, dir, 'generate-keypair', '-keyAlias', key,
      '-keyAlg', 'ECC', '-keySize', 'NIST-P-256', ...options)
    signer(env, dir, 'generate-app-cert', '-keyAlias', key, ...algorithm,
      '-issuer', 'C=CN,O=OpenHarmony,OU=OpenHarmony Team,CN=OpenHarmony Application CA',
      '-issuerKeyAlias', 'openharmony application ca', '-issuerKeyPwd', password,
      '-subject', 'C=CN,O=OpenHarmony,OU=NoteLume,CN=NoteLume KaiHong Debug',
      '-subCaCertFile', 'sub.cer', '-rootCaCertFile', 'root.cer', '-outForm', 'certChain',
      '-outFile', appCert, '-validity', '365', ...options)
  }

  const cert = certificates(appCert).find(cert => !cert.ca)
  const template = JSON.parse(readFileSync(join(lib, 'UnsgnedDebugProfileTemplate.json'), 'utf8'))
  const now = Math.floor(Date.now() / 1000)
  template.uuid = randomUUID()
  template.validity = { 'not-before': now - 3600, 'not-after': Math.min(now + 30 * 86400, Date.parse(cert.validTo) / 1000) }
  template['bundle-info']['bundle-name'] = kaihongBundle
  template['bundle-info']['development-certificate'] = cert.toString().trim() + '\n'
  template['debug-info']['device-ids'] = [udid]
  template.acls['allowed-acls'] = []
  template.permissions['restricted-permissions'] = []
  const profile = join(dir, 'debug.json')
  const signedProfile = join(dir, 'debug.p7b')
  writeFileSync(profile, JSON.stringify(template, null, 2))
  try {
    signer(env, dir, 'sign-profile', '-keyAlias', 'openharmony application profile debug',
      '-profileCertFile', profileCert, '-inFile', profile, '-outFile', signedProfile, ...sign)
    signer(env, dir, 'sign-app', '-keyAlias', key, '-appCertFile', appCert,
      '-profileFile', signedProfile, '-inFile', unsigned, '-outFile', signed, '-compatibleVersion', '23', ...sign)
  } finally {
    rmSync(profile, { force: true })
    rmSync(signedProfile, { force: true })
  }
  if (verifySignature(env, signed) !== cert.fingerprint256.replaceAll(':', '').toLowerCase()) {
    throw new Error('应用签名和本机调试证书不一致。')
  }
}
// CI 只对隔离的测试包验证 SDK 示例签名，未绑定测试设备。
export function signCiDebug({ env, dir, unsigned, signed, metadata }) {
  if (!testPackage(metadata, unsigned, ciBundle, 20, 'arm64-v8a')) throw new Error('CI 调试签名仅允许 API 20 ARM64 测试包。')
  const password = env.OHOS_SDK_TEST_PASSWORD
  if (!password) throw new Error('请设置 OHOS_SDK_TEST_PASSWORD（OpenHarmony 示例密钥库密码）。')
  const lib = join(env.OHOS_HOME, 'toolchains/lib')
  const profileCert = join(lib, 'OpenHarmonyProfileDebug.pem')
  const store = join(dir, 'dev.p12')
  const appCert = join(dir, 'app.pem')
  const key = 'notelume-ci-dev'
  mkdirSync(dir, { recursive: true })
  if (!existsSync(store)) copyFileSync(join(lib, 'OpenHarmony.p12'), store)
  const options = ['-keyPwd', password, '-keystorePwd', password, '-keystoreFile', store]
  const algorithm = ['-signAlg', 'SHA256withECDSA']
  const sign = ['-mode', 'localSign', ...algorithm, ...options]
  if (!existsSync(appCert)) {
    const chain = certificates(profileCert)
    const root = chain.find(cert => cert.ca && cert.issuer === cert.subject)
    const sub = chain.find(cert => cert.ca && cert.issuer === root.subject && cert.subject !== root.subject)
    writeFileSync(join(dir, 'root.cer'), root.toString())
    writeFileSync(join(dir, 'sub.cer'), sub.toString())
    const keys = javaTool(env, dir, 'keytool', ['-list', '-keystore', store, '-storepass', password])
    if (!keys.includes(key)) signer(env, dir, 'generate-keypair', '-keyAlias', key,
      '-keyAlg', 'ECC', '-keySize', 'NIST-P-256', ...options)
    signer(env, dir, 'generate-app-cert', '-keyAlias', key, ...algorithm,
      '-issuer', 'C=CN,O=OpenHarmony,OU=OpenHarmony Team,CN=OpenHarmony Application CA',
      '-issuerKeyAlias', 'openharmony application ca', '-issuerKeyPwd', password,
      '-subject', 'C=CN,O=OpenHarmony,OU=NoteLume,CN=NoteLume CI Debug',
      '-subCaCertFile', 'sub.cer', '-rootCaCertFile', 'root.cer', '-outForm', 'certChain',
      '-outFile', appCert, '-validity', '365', ...options)
  }
  const cert = certificates(appCert).find(cert => !cert.ca)
  const template = JSON.parse(readFileSync(join(lib, 'UnsgnedDebugProfileTemplate.json'), 'utf8'))
  const now = Math.floor(Date.now() / 1000)
  template.uuid = randomUUID()
  template.validity = { 'not-before': now - 3600, 'not-after': Math.min(now + 30 * 86400, Date.parse(cert.validTo) / 1000) }
  template['bundle-info']['bundle-name'] = ciBundle
  template['bundle-info']['development-certificate'] = cert.toString().trim() + '\n'
  template['debug-info']['device-ids'] = []
  template.acls['allowed-acls'] = []
  template.permissions['restricted-permissions'] = []
  const profile = join(dir, 'debug.json')
  const signedProfile = join(dir, 'debug.p7b')
  writeFileSync(profile, JSON.stringify(template, null, 2))
  try {
    signer(env, dir, 'sign-profile', '-keyAlias', 'openharmony application profile debug',
      '-profileCertFile', profileCert, '-inFile', profile, '-outFile', signedProfile, ...sign)
    signer(env, dir, 'sign-app', '-keyAlias', key, '-appCertFile', appCert,
      '-profileFile', signedProfile, '-inFile', unsigned, '-outFile', signed,
      '-compatibleVersion', String(metadata.minApi), ...sign)
  } finally {
    rmSync(profile, { force: true })
    rmSync(signedProfile, { force: true })
  }
  const fp = verifySignature(env, signed)
  if (fp !== cert.fingerprint256.replaceAll(':', '').toLowerCase()) {
    throw new Error('签名证书与 CI 调试证书不一致。')
  }
  return fp
}
