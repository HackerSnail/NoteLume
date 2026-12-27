// Test systems have no AppGallery runtime and must not import Huawei-only kits.
import { common } from '@kit.AbilityKit'
import { DocumentReply } from './DocumentBridge'

export async function storeUpdate(context: common.UIAbilityContext, command: string): Promise<DocumentReply> {
  return { status: 'unsupported' }
}
