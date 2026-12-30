import { Want } from '@kit.AbilityKit'
import { util } from '@kit.ArkTS'
import { sharedRecords } from './SystemShare'
import { DocumentReply } from './DocumentBridge'

export interface ShareRecord {
  utd: string
  content?: string
  title?: string
  uri?: string
}

interface SharedClip {
  text: string
  title: string
  link: boolean
}

interface ShareResult {
  sharedClip: SharedClip
}

function plainWant(want: Want): ShareRecord[] {
  const type = want.type || ''
  const link = type === 'general.hyperlink' || type === 'text/uri-list'
  if (!link && type !== 'text/plain' && type !== 'general.plain-text') return []
  const params = want.parameters
  const text = params?.['ohos.extra.param.key.TEXT'] ?? params?.['text'] ?? (link ? want.uri : '')
  const title = params?.['ohos.extra.param.key.SUBJECT'] ?? params?.['title']
  if (typeof text !== 'string' || (want.uri && (!link || !/^https?:\/\//i.test(want.uri)))) return []
  const item: ShareRecord = {
    utd: link ? 'general.hyperlink' : 'general.plain-text',
    content: text, title: typeof title === 'string' ? title : ''
  }
  return [item]
}

// Only text crosses into the review form. A share cannot grant a path,
// select a vault, enable the extension listener or publish a clip by itself.
export async function readShare(want: Want): Promise<DocumentReply> {
  let records: ShareRecord[] = []
  try { records = await sharedRecords(want) } catch (_) {}
  if (records.length === 0) records = plainWant(want)
  if (records.length !== 1) return { status: 'cancelled' }
  const record = records[0]
  const link = record.utd === 'general.hyperlink'
  const text = record.content
  if ((!link && record.utd !== 'general.plain-text') || record.uri ||
    typeof text !== 'string' || !text.trim() || text.includes('\u0000') ||
    (link && !/^https?:\/\/[^\s]+$/i.test(text.trim()))) return { status: 'cancelled' }
  const title = typeof record.title === 'string' ? record.title : ''
  if (text.length > 204800 || title.length > 4096 ||
    util.TextEncoder.create('utf-8').encodeInto(text + title).byteLength > 204800) return { status: 'too_large' }
  const input: ShareResult = { sharedClip: { text, title, link } }
  return { status: 'ok', value: JSON.stringify(input) }
}
