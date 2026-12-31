import { common, Want } from '@kit.AbilityKit'
import { deviceInfo } from '@kit.BasicServicesKit'
import { fileIo, fileShare, fileUri, picker } from '@kit.CoreFileKit'
import * as native from 'libnotelume_ohos.so'
import { DocumentBridge, DocumentOptions } from './DocumentBridge'
import { storeUpdate } from './StoreUpdate'
import { AiBridge, AiCommand } from './AiBridge'
import { QdRegistry } from './QdRegistry'
import { GitBridge, GitRequest } from './GitBridge'
import { ImageBridge } from './ImageBridge'
import { clipboardBridge, ClipboardOptions } from './ClipboardBridge'
import { WindowBridge, WindowRequest } from './WindowBridge'

interface Request {
  id: number
  plugin: string
  command: string
  payload: string
}

interface PolicyRequest {
  uri?: string
  keep?: string
}

interface Reply {
  status: string
  value?: string
  device?: string
  uri?: string
  path?: string
  name?: string
  persisted?: boolean
}

function policy(uri: string): fileShare.PolicyInfo[] {
  return [{ uri, operationMode: fileShare.OperationMode.READ_MODE | fileShare.OperationMode.WRITE_MODE }]
}

function supportsFolders(): boolean {
  return canIUse('SystemCapability.FileManagement.UserFileService.FolderSelection') &&
    canIUse('SystemCapability.FileManagement.AppFileService.FolderAuthorization')
}

async function persistent(uri: string): Promise<boolean> {
  const checks = await fileShare.checkPersistentPermission(policy(uri))
  return checks.length === 1 && checks[0] === true
}

async function localDirectory(uri: string): Promise<Reply> {
  if (!uri.startsWith('file://')) return { status: 'unsupported' }
  const file = new fileUri.FileUri(uri)
  if (file.isRemoteUri() || !file.path.startsWith('/')) return { status: 'unsupported' }
  const info = await fileIo.lstat(file.path)
  if (info.isSymbolicLink() || !info.isDirectory() ||
    !await fileIo.access(file.path, fileIo.AccessModeType.READ_WRITE, fileIo.AccessFlagType.LOCAL)) {
    return { status: 'unsupported' }
  }
  // fileUri.path is temporary. Never derive it by decoding or concatenating URI text.
  await fileIo.listFile(file.path, { listNum: 1 })
  return { status: 'ok', path: file.path, uri, name: file.name }
}

// Only the Rust plugin calls this object. The WebView receives an opaque vault ID.
export class VaultBridge {
  readonly windows: WindowBridge
  private ai: AiBridge = new AiBridge()
  private registry: QdRegistry = new QdRegistry()
  private git: GitBridge = new GitBridge()
  private images: ImageBridge = new ImageBridge()
  private closed: boolean = false
  private context: common.UIAbilityContext
  private documents: DocumentBridge
  constructor(context: common.UIAbilityContext) {
    this.context = context
    this.windows = new WindowBridge(context)
    this.documents = new DocumentBridge(context)
  }

  close(): void {
    this.closed = true
    this.windows.detach()
    clipboardBridge.detach()
    this.documents.close()
    this.registry.cancel()
    this.git.cancel()
    this.images.cancel()
    this.ai.stopAll()
  }

  enqueueDocument(want: Want): boolean {
    if (this.closed) return false
    if (want.action === 'ohos.want.action.sendData') return this.documents.enqueueShare(want)
    return want.action === 'ohos.want.action.viewData' &&
      !!want.uri && this.documents.enqueue(want.uri)
  }

  setBackground(background: boolean): void {
    clipboardBridge.setBackground(background)
    this.ai.setBackground(background)
    this.registry.setBackground(background)
    this.git.setBackground(background)
    this.images.setBackground(background)
  }

  async dispatch(input: string): Promise<void> {
    if (this.closed) return
    const request = JSON.parse(input) as Request
    let result: Reply = { status: 'unsupported' }
    try {
      if (request.plugin === 'vault') {
        if (request.command === 'window') {
          const reply = await this.windows.run(JSON.parse(request.payload) as WindowRequest)
          result = { status: reply.status, value: reply.value }
        } else if (request.command === 'copyText' || request.command === 'requestPaste') {
          const reply = await clipboardBridge.run(request.command, JSON.parse(request.payload) as ClipboardOptions)
          result = { status: reply.status, value: reply.value }
        } else if (request.command === 'qdFetch') {
          const input = JSON.parse(request.payload) as DocumentOptions
          const reply = await this.registry.fetch(input.url || '')
          result = { status: reply.status, value: reply.value }
        } else if (request.command === 'imageFetch' || request.command === 'imageCopy') {
          const data = JSON.parse(request.payload) as DocumentOptions
          const reply = request.command === 'imageFetch' ?
            await this.images.fetch(data.url || '') : await this.images.copy(data.data || '')
          result = { status: reply.status, value: reply.value }
        } else if (request.command.startsWith('git')) {
          const reply = await this.git.run(request.command, JSON.parse(request.payload) as GitRequest)
          result = { status: reply.status, value: reply.value }
        } else if (request.command.startsWith('ai')) {
          if (request.command === 'aiStopAll') {
            this.registry.cancel()
            this.git.cancel()
            this.images.cancel()
          }
          const reply = await this.ai.run(request.command, JSON.parse(request.payload) as AiCommand)
          result = { status: reply.status, value: reply.value }
        } else if (request.command === 'checkUpdate' || request.command === 'showUpdate') {
          const update = await storeUpdate(this.context, request.command)
          result = { status: update.status, value: update.value }
        } else if (['url', 'save', 'export', 'saveImage', 'saveBundle', 'savePdf', 'pickNote', 'pickNearby',
          'pickDocx', 'pickSkill', 'pickShot', 'pickImages', 'takeDocument'].includes(request.command)) {
          const doc = await this.documents.run(request.command, JSON.parse(request.payload) as DocumentOptions)
          result = { status: doc.status, value: doc.value }
        } else {
          result = await this.run(request.command, JSON.parse(request.payload) as PolicyRequest)
        }
      }
    } catch (error) {
      // Never forward a system error message containing the user's URI or filesystem path.
      const code = (error as BusinessErrorCode).code
      result = { status: code === 13900002 ? 'not_found' : code === 13900012 || code === 201 ||
        request.command === 'restore' || request.command === 'check' ? 'permission_lost' : 'io' }
    }
    if (!this.closed) native.tauriOhosPluginResponse(request.id, true, JSON.stringify(result))
  }

  private async run(command: string, data: PolicyRequest): Promise<Reply> {
    if (command === 'info') return { status: 'ok', device: deviceInfo.deviceType }
    if (!supportsFolders()) return { status: 'unsupported' }
    if (command === 'pick') {
      const view = new picker.DocumentViewPicker(this.context)
      const options = new picker.DocumentSelectOptions()
      options.selectMode = picker.DocumentSelectMode.FOLDER
      options.maxSelectNumber = 1
      const items = await view.select(options)
      if (!items || items.length === 0) return { status: 'cancelled' }
      if (items.length !== 1 || !items[0]) return { status: 'unsupported' }
      const result = await localDirectory(items[0])
      if (result.status === 'ok') result.persisted = await persistent(items[0])
      return result
    }
    const uri = data.uri
    if (!uri || this.closed) return { status: 'cancelled' }
    const policies = policy(uri)
    if (command === 'release') {
      if (await persistent(uri)) {
        if (data.keep) {
          // Different picker URIs can describe the same location or overlapping grants.
          const oldRoot = new fileUri.FileUri(uri).path.replace(/\/+$/, '') + '/'
          const currentRoot = new fileUri.FileUri(data.keep).path.replace(/\/+$/, '') + '/'
          if (oldRoot.startsWith(currentRoot) || currentRoot.startsWith(oldRoot)) {
            return { status: 'unsupported' }
          }
        }
        await fileShare.deactivatePermission(policies)
        await fileShare.revokePermission(policies)
      }
      return { status: 'ok' }
    }
    if (command === 'checkOnce') return await localDirectory(uri)
    if (command === 'persist') {
      try {
        await fileShare.persistPermission(policies)
      } catch (error) {
        // Some PC pickers issue a valid temporary grant without the persistence flag.
        // Never report that as durable. Rust will require a separate confirmation
        // and will re-check the selected folder before every temporary operation.
        if (await persistent(uri)) return { status: 'permission_lost' }
        const selected = await localDirectory(uri)
        return { status: selected.status === 'ok' ? 'temporary_available' : selected.status }
      }
    } else if (command !== 'restore' && command !== 'check') {
      return { status: 'unsupported' }
    }
    if (!await persistent(uri)) return { status: 'permission_lost' }
    if (command === 'check') return { status: 'ok' }
    await fileShare.activatePermission(policies)
    return await localDirectory(uri)
  }
}

interface BusinessErrorCode {
  code: number
}
