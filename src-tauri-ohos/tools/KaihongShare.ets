import { Want } from '@kit.AbilityKit'
import { ShareRecord } from './ShareInput'

export async function sharedRecords(_want: Want): Promise<ShareRecord[]> {
  // OpenHarmony senders can still pass plain text or a URL on the Want.
  return []
}
