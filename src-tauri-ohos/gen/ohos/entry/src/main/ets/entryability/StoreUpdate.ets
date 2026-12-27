import { common } from '@kit.AbilityKit'
import { updateManager } from '@kit.AppGalleryKit'
import { DocumentReply } from './DocumentBridge'

export async function storeUpdate(context: common.UIAbilityContext, command: string): Promise<DocumentReply> {
  if (!canIUse('SystemCapability.AppGalleryService.Distribution.Update')) {
    return { status: 'unsupported' }
  }
  if (command === 'checkUpdate') {
    const result = await updateManager.checkAppUpdate(context)
    return { status: 'ok', value: JSON.stringify(result.updateAvailable === updateManager.UpdateAvailableCode.LATER_VERSION_EXIST) }
  }
  if (command === 'showUpdate') {
    const result = await updateManager.showUpdateDialog(context)
    return { status: result === updateManager.ShowUpdateResultCode.SHOW_DIALOG_SUCCESS ? 'ok' : 'io' }
  }
  return { status: 'unsupported' }
}
