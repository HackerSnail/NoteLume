import { t } from '../i18n.js'
import { setIcon } from '../icons.js'
import { attachmentLink, base64ToBytes, extOf, IMG_EXTS, pastedImageName } from '../attachments.js'
import { fileToBase64 } from '../tauri-bridge.js'
import { imageFileName } from '../image-source.js'
import { closeImage, openImageSource, setImageActions } from '../img-viewer.js'
import { activeVault, captureAccess, dirName, explain, invoke, native, system, writeClipboardText } from './commands.js'
import { publish } from './events.js'
import { msg } from './messages.js'
import { ask, message, save } from './dialog.js'

const raster = /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|svg\+xml);base64,/i
const remote = /^https?:/i
const refreshers = new Set()
let generation = 0

// The same virtual path can be re-authorized with different bytes. Only
// keep a bounded cache of rendered local attachments for the current grant.
function imageCache() {
  const entries = new Map()
  const maxChars = 24 * 1024 * 1024
  let used = 0
  function remove(key) {
    used -= entries.get(key)?.length || 0
    entries.delete(key)
  }
  return {
    get(key) {
      const uri = entries.get(key)
      if (uri) {
        entries.delete(key)
        entries.set(key, uri)
      }
      return uri
    },
    set(key, uri) {
      remove(key)
      if (!uri || uri.length > maxChars) return
      while (used + uri.length > maxChars || entries.size >= 128) remove(entries.keys().next().value)
      entries.set(key, uri)
      used += uri.length
    },
  }
}

function onRenew(root, refresh) {
  const renew = () => { if (root && root === activeVault()?.root) refresh() }
  refreshers.add(renew)
  return () => refreshers.delete(renew)
}

function address(src) {
  let url
  try { url = new URL(src) } catch { return null }
  url.hash = ''
  if (!/^https:\/\//i.test(src) || /[\\\s\u0000-\u001f]/.test(src) || url.href.length > 4096 ||
    url.username || url.password || url.port === '0' || !url.hostname.includes('.') ||
    /(^|\.)local(host)?$|\.$|^[0-9.]+$/.test(url.hostname) || url.hostname.startsWith('[')) return null
  return url
}

let notice, timer
function notify(text) {
  if (!notice) {
    notice = document.createElement('div')
    notice.className = 'oh-image-notice'
    notice.setAttribute('role', 'status')
  }
  notice.textContent = text
  document.body.append(notice)
  clearTimeout(timer)
  timer = setTimeout(() => notice.remove(), 3000)
}

function run(action) {
  return async () => {
    try { await action() }
    catch (error) {
      if (error !== 'cancelled' && error?.code !== 'cancelled') {
        await message(t('status.imgFail', { msg: explain(error) }))
      }
    }
  }
}

// The Picker returns names and bounded bytes only. The destination comes
// from the original note, never from the Picker or the currently focused tab.
async function insert(ctx, files, isCurrent, apply) {
  const current = activeVault()
  const access = captureAccess(current)
  const check = () => {
    access()
    if (current.root !== ctx.vaultRoot || !ctx.mdRel || !isCurrent()) throw 'image_changed'
  }
  const links = []
  const folder = ctx.attachDir || [dirName(ctx.mdRel), 'assets'].filter(Boolean).join('/')
  try {
    check()
    const picked = !files
    const items = picked ? await system('pickImages') : files
    if (!items?.length) return
    check()
    if (items.length > 8 || items.reduce((sum, file) => sum + (picked
      ? Math.floor(file.data.length * 3 / 4) - (file.data.match(/=+$/)?.[0].length || 0) : file.size), 0) > 24 * 1024 * 1024) {
      throw 'image_batch'
    }
    const types = items.map(file => {
      const ext = extOf(file.name) || ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
        'image/gif': 'gif' })[file.type]
      if (!IMG_EXTS.includes(ext)) throw 'image_format'
      return ext
    })
    let failure
    for (const [index, file] of items.entries()) {
      check()
      try {
        const dataBase64 = picked ? file.data : await fileToBase64(file)
        check()
        const name = pastedImageName(base64ToBytes(dataBase64), types[index])
        const path = await invoke('import_vault_file', { vaultRoot: ctx.vaultRoot,
          args: { destDirRel: folder, name, dataBase64 } })
        links.push(attachmentLink(ctx.mdRel, path))
      } catch (reason) {
        failure = reason
        if (reason?.code !== 'image_format') break
      }
    }
    check()
    if (links.length) {
      apply(links)
      notify(t('status.imgInserted', { n: links.length }))
    }
    if (failure) throw failure
  } catch (reason) {
    if (reason !== 'cancelled' && current === activeVault()) await message(t('status.imgFail', { msg: explain(reason) }))
  } finally {
    if (links.length && current === activeVault() && !current.revoked) {
      publish('nl:vault-changed', { vaultRoot: current.root, kind: 'image' })
    }
  }
}

// A one-time confirmation belongs to one element in one notebook. The
// downloaded bytes are never written into Markdown or a persistent cache.
async function load(img, src, check) {
  check()
  if (img.__rel !== src || !img.isConnected) throw 'cancelled'
  const current = img.getAttribute('src')
  if (raster.test(current)) return current
  if (img.__loading) throw 'image_busy'
  const url = address(src)
  if (!url) throw 'image_url'
  const button = img.__prompt
  const valid = () => {
    check()
    if (!img.isConnected || img.__rel !== src || !button || img.__prompt !== button) throw 'cancelled'
  }
  img.__loading = button
  try {
    const confirmed = await ask(msg('image_confirm') + '\n\n' + url.href, msg('image_load') + ' · ' + url.host, [
      [t('common.cancel'), 'cancel'], [msg('image_load'), 'load', true],
    ], { foregroundOnly: true })
    if (confirmed !== 'load') throw 'cancelled'
    valid()
    button.disabled = true
    button.textContent = t('common.loading')
    const uri = await invoke('fetch_remote_image_data_uri', { url: url.href })
    valid()
    if (!raster.test(uri)) throw 'image_format'
    const probe = new Image()
    probe.src = uri
    try { await probe.decode() } catch { throw 'image_format' }
    valid()
    img.src = uri
    img.classList.remove('oh-image-hidden')
    button.remove()
    img.__prompt = null
    return uri
  } finally {
    if (img.__loading === button) img.__loading = null
    if (button?.isConnected) {
      button.disabled = false
      button.textContent = msg('image_load') + ' · ' + url.host
    }
  }
}

function defer(img, src) {
  if (img.__grant === generation && img.__rel === src && (img.__prompt || raster.test(img.getAttribute('src')))) return
  clear(img)
  img.__grant = generation
  img.__rel = src
  img.removeAttribute('src')
  img.classList.add('oh-image-hidden')
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'oh-image-load'
  button.contentEditable = 'false'
  button.__image = img
  img.__prompt = button
  const url = address(src)
  setIcon(button, 'image', url ? msg('image_load') + ' · ' + url.host : msg('image_url'))
  const check = captureAccess()
  button.onmousedown = event => event.preventDefault()
  button.onclick = event => {
    event.preventDefault()
    event.stopPropagation()
    void run(() => load(img, src, check))()
  }
  img.after(button)
}

function clear(img) {
  img.__prompt?.remove()
  img.__loading = null
  img.__prompt = null
  img.__grant = null
  img.classList.remove('oh-image-hidden')
}

function actions(img, src, read) {
  const access = captureAccess()
  const rel = img.__rel, key = img.__key, view = img.__view, grant = generation
  let rendered = img.getAttribute('src')
  const check = () => {
    access()
    if (!img.isConnected || generation !== grant || rel !== img.__rel || key !== img.__key || view !== img.__view ||
      (raster.test(rendered) && img.getAttribute('src') !== rendered)) throw 'cancelled'
  }
  const bytes = async () => {
    check()
    const uri = img.getAttribute('src')
    const data = raster.test(uri) ? uri : remote.test(src) ? await load(img, src, check) : await read?.()
    check()
    if (!raster.test(data)) throw 'image_format'
    rendered = img.getAttribute('src')
    if (raster.test(rendered) && rendered !== data) throw 'cancelled'
    return data
  }
  return {
    save: run(async () => {
      const dataUri = await bytes()
      check()
      const name = imageFileName(src, dataUri)
      const path = await save({ defaultPath: name, title: t('dlg.saveFile') })
      if (!path) return
      check()
      const saved = await invoke('save_image_from_data_uri', { path, dataUri })
      notify(t('status.imgSaved', { name: saved || name }))
    }),
    copy: run(async () => {
      const dataUri = await bytes()
      check()
      await invoke('copy_image_data_uri', { dataUri })
      notify(t('status.imgCopied'))
    }),
    link: run(async () => {
      check()
      await writeClipboardText(src)
      notify(t('status.imgLinkCopied'))
    }),
  }
}

function bind(pane) {
  // Touch users can reach Save and Copy from the viewer even if ArkWeb
  // reserves the long press for the system text selection menu.
  pane.addEventListener('click', event => {
    const img = event.target.closest('.nl-img-host > img')
    if (!img || !raster.test(img.getAttribute('src'))) return
    if (event.pointerType !== 'touch' && document.documentElement.dataset.formFactor !== 'phone' && event.detail !== 2) return
    event.preventDefault()
    event.stopPropagation()
    const title = img.alt || (!/^data:/i.test(img.__rel) && img.__rel) || ''
    openImageSource(img.getAttribute('src'), title, img.__rel)
  }, true)
}

function install() {
  setImageActions(actions)
  for (const name of ['nl:access-lost', 'nl:grant-changed']) {
    window.addEventListener(name, () => {
      generation++
      images.cache = imageCache()
      closeImage()
      notice?.remove()
      if (name === 'nl:grant-changed') for (const renew of refreshers) renew()
    })
  }
}

export const images = {
  defer, clear, actions, bind, install, onRenew, cache: imageCache(),
  insert: native ? insert : null,
  key: (ctx, src) => JSON.stringify([generation, ctx.vaultRoot, ctx.mdRel, src]),
}
