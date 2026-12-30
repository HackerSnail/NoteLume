import { Want } from '@kit.AbilityKit'
import { systemShare } from '@kit.ShareKit'

// Keep Share Kit out of builds for devices with no Huawei system services.
export async function sharedRecords(want: Want): Promise<systemShare.SharedRecord[]> {
  if (!canIUse('SystemCapability.Collaboration.SystemShare')) return []
  const data = await systemShare.getSharedData(want)
  return data.getRecords()
}
