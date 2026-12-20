import h from '@satorijs/element'
import { Channel } from '@satorijs/protocol'
import type { Context } from 'cordis'
import type { Bot, Bots, NeutralEvent, NeutralUser } from '@luckylillia-dev/plugin-sdk'
import { normalizePlatform } from '../common/platform'

const NTQQ_CHAT_TYPE_GROUP = 2
const NTQQ_AT_TYPE_ALL = 1
const NTQQ_AT_TYPE_ONE = 2
const NTQQ_ELEMENT_TYPE_FILE = 3
const NTQQ_ELEMENT_TYPE_STRUCT_LONG_MSG = 13
const NTQQ_ELEMENT_TYPE_MULTI_FORWARD = 16

const EPOCH_MS_THRESHOLD = 1e12
const MAX_PREVIEW_LINES = 6
const MAX_PREVIEW_CHARS = 320
const MAX_TRACKED_ENTRIES = 512
const MESSAGE_DEDUPE_TTL_MS = 60_000
const QUOTE_CACHE_TTL_MS = 30 * 60_000
const PENDING_SUPPLEMENTAL_TTL_MS = 30_000
const CROSS_SOURCE_EVENT_DEDUPE_MS = 2_000
const REPLY_FALLBACK_TIMEOUT_MS = 500

const XML_MULTIMSG_SERVICE_REGEX = /\bserviceID\s*=\s*["']35["']|\baction\s*=\s*["']viewMultiMsg["']/i
const XML_RESID_REGEX = /\b(?:m_resid|resid)\s*=\s*["']([^"']+)["']/i
const XML_FILENAME_REGEX = /\b(?:m_fileName|fileName)\s*=\s*["']([^"']+)["']/i
const XML_BRIEF_REGEX = /\bbrief\s*=\s*["']([^"']+)["']/i
const XML_TITLE_TAG_REGEX = /<title\b[^>]*>([^<]+)<\/title>/gi
const XML_SUMMARY_TAG_REGEX = /<summary\b[^>]*>([^<]+)<\/summary>/i
const HTTP_URL_REGEX = /^https?:\/\//i

// Matches NTQQ's known QQ robot UIN ranges used by the protocol's universal user decoder.
const ROBOT_UIN_RANGES: readonly [number, number][] = [
  [3328144510, 3328144510],
  [2854196301, 2854216399],
  [66600000, 66600000],
  [3889000000, 3889999999],
  [4010000000, 4019999999],
]

export interface NTMultiForwardMsgElement {
  xmlContent?: string
  resId?: string
  fileName?: string
  title?: string | null
  preview?: string[] | string | null
  summary?: string | null
  prompt?: string | null
}

export interface NTStructLongMsgElement {
  xmlContent?: string
  resId?: string
}

export interface NTFileElement {
  fileMd5?: string
  fileName?: string
  filePath?: string
  fileSize?: number | string
  folderId?: string
  expireTime?: number
  fileUuid?: string
  fileBizId?: number
}

export interface NTRawMessageElement {
  elementType?: number
  textElement?: {
    atType?: number
    atUin?: number | string
    content?: string
  }
  replyElement?: {
    replyMsgSeq?: number | string
    replyMsgTime?: number
    senderUin?: number | string
    senderUid?: string
    replyMsgClientSeq?: number
  }
  picElement?: Record<string, unknown>
  pttElement?: Record<string, unknown>
  videoElement?: Record<string, unknown>
  fileElement?: NTFileElement
  marketFaceElement?: Record<string, unknown>
  faceElement?: Record<string, unknown>
  arkElement?: {
    bytesData?: string
  }
  markdownElement?: {
    content?: string
  }
  inlineKeyboardElement?: {
    rows?: unknown[]
  }
  structLongMsgElement?: NTStructLongMsgElement
  multiForwardMsgElement?: NTMultiForwardMsgElement
}

export interface NTRawMessage {
  msgId?: string
  msgTime?: number | string
  msgSeq?: number | string
  senderUid?: string
  senderUin?: number | string
  peerUid?: string
  peerUin?: number | string
  sendNickName?: string
  sendMemberName?: string
  chatType?: number
  elements?: NTRawMessageElement[]
  peerName?: string
}

export interface NTMessageCreatedEvent {
  message?: NTRawMessage
}

export interface NTGroupNudgeEvent {
  groupCode: number | string
  senderUin: number | string
  senderUid?: string
  receiverUin: number | string
  receiverUid?: string
  displayAction?: string
  displaySuffix?: string
  displayActionImgUrl?: string
}

export interface NTFriendNudgeEvent {
  uin: number | string
  uid?: string
  isSelfSend?: boolean
  isSelfReceive?: boolean
  displayAction?: string
  displaySuffix?: string
  displayActionImgUrl?: string
}

export interface NTFriendAddedEvent {
  uin: number | string
  uid?: string
}

export interface NTFriendRemovedEvent {
  uin: number | string
  uid?: string
}

export interface NTGroupDisbandEvent {
  groupCode: number | string
  operatorUin?: number | string
  operatorUid?: string
}

export interface NTGroupAdminChangedEvent {
  groupCode: number | string
  targetUin: number | string
  targetUid?: string
  operatorUin?: number | string
  operatorUid?: string
  isSet: boolean
}

export interface NTGroupMuteEvent {
  groupCode: number | string
  memberUin: number | string
  memberUid?: string
  operatorUin?: number | string
  operatorUid?: string
  duration: number
}

export interface NTGroupWholeMuteEvent {
  groupCode: number | string
  operatorUin?: number | string
  operatorUid?: string
  isMute: boolean
}

export interface NTGroupEssenceMessageChangedEvent {
  groupCode: number | string
  msgId?: string
  msgSeq?: number | string
  msgRandom?: number
  senderUin?: number | string
  senderUid?: string
  operatorUin?: number | string
  operatorUid?: string
  isSet: boolean
}

export interface NTGroupMemberCardNameChangedEvent {
  groupCode: number | string
  uin: number | string
  uid?: string
  oldCardName?: string
  newCardName?: string
}

export interface NTGroupMemberSpecialTitleChangedEvent {
  groupCode: number | string
  uin: number | string
  uid?: string
  newSpecialTitle?: string
}

export interface NTProfileLikeEvent {
  uin: number | string
  uid?: string
  nick?: string
  times?: number
}

export interface NTPinChangedEvent {
  chatType: number
  peerUin?: number | string
  peerUid?: string
  isPinned: boolean
}

interface PendingSupplemental {
  elements: h[]
  at: number
}

type EventBus = {
  on(event: string, listener: (payload: any) => void | Promise<void>): () => void
}

function cleanString(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function normalizeUin(value: unknown): string {
  const normalized = cleanString(value)
  return normalized && normalized !== '0' ? normalized : ''
}

function isRobotUin(uin: string): boolean {
  const numeric = Number(uin)
  return Number.isFinite(numeric) && ROBOT_UIN_RANGES.some(([min, max]) => numeric >= min && numeric <= max)
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, maxSize = MAX_TRACKED_ENTRIES): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > maxSize) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function hasRecent(map: Map<string, number>, key: string, ttlMs: number, now = Date.now()): boolean {
  const at = map.get(key)
  if (at === undefined) return false
  if (now - at > ttlMs) {
    map.delete(key)
    return false
  }
  return true
}

function consumeRecent(map: Map<string, number>, key: string, ttlMs: number, now = Date.now()): boolean {
  if (!hasRecent(map, key, ttlMs, now)) return false
  map.delete(key)
  return true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Decodes common XML/HTML entities found in QQ MultiMsg XML payloads. */
export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#44;/g, ',')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
}

/** Encodes an NTQQ message ID using the `${chatType}|${peerUid}|${msgSeq}` format. */
export function encodeNTQQMessageId(
  chatType: number | undefined,
  peerUid: string | undefined,
  msgSeq: number | string | undefined,
): string | undefined {
  const normalizedChatType = Number(chatType)
  const normalizedPeerUid = cleanString(peerUid)
  const normalizedSeq = cleanString(msgSeq)
  if (!Number.isFinite(normalizedChatType) || !normalizedPeerUid || !normalizedSeq) return
  return `${normalizedChatType}|${normalizedPeerUid}|${normalizedSeq}`
}

/** Resolves guild/channel/direct routing from an NTQQ message or peer record. */
export function resolveNTQQChannelRouting(data: {
  chatType?: number
  peerUid?: string
  peerUin?: number | string
  senderUin?: number | string
}): { guildId?: string; channelId?: string; isDirect: boolean } {
  if (data.chatType === NTQQ_CHAT_TYPE_GROUP) {
    const groupId = cleanString(data.peerUid) || normalizeUin(data.peerUin)
    return groupId ? { guildId: groupId, channelId: groupId, isDirect: false } : { isDirect: false }
  }
  const peerUin = normalizeUin(data.peerUin) || normalizeUin(data.senderUin)
  return peerUin ? { channelId: `private:${peerUin}`, isDirect: true } : { isDirect: true }
}

/** Extracts `resId`, `fileName`, and a bounded human-readable preview from QQ MultiMsg/struct XML. */
export function extractMultiForwardXmlPreview(rawXml: string): {
  resId: string
  fileName: string
  preview: string
  isMultiMsg: boolean
} {
  const trimmed = rawXml.trim()
  if (!trimmed) return { resId: '', fileName: '', preview: '', isMultiMsg: false }

  const resId = decodeHtmlEntities(trimmed.match(XML_RESID_REGEX)?.[1] ?? '').trim()
  const fileName = decodeHtmlEntities(trimmed.match(XML_FILENAME_REGEX)?.[1] ?? '').trim()
  const isMultiMsg = XML_MULTIMSG_SERVICE_REGEX.test(trimmed)

  const parts: string[] = []
  const seen = new Set<string>()
  const pushPart = (raw?: string | null) => {
    if (!raw) return
    const cleaned = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim()
    if (!cleaned || seen.has(cleaned)) return
    seen.add(cleaned)
    parts.push(cleaned)
  }

  for (const match of trimmed.matchAll(XML_TITLE_TAG_REGEX)) {
    if (parts.length >= MAX_PREVIEW_LINES) break
    pushPart(match[1])
  }
  pushPart(trimmed.match(XML_SUMMARY_TAG_REGEX)?.[1])
  if (!parts.length) pushPart(trimmed.match(XML_BRIEF_REGEX)?.[1])

  return {
    resId,
    fileName,
    preview: parts.join(' | ').slice(0, MAX_PREVIEW_CHARS),
    isMultiMsg,
  }
}

function buildForwardElement(multiForward: NTMultiForwardMsgElement | undefined): h | undefined {
  const xmlInfo = extractMultiForwardXmlPreview(String(multiForward?.xmlContent ?? ''))
  const resId = cleanString(multiForward?.resId) || xmlInfo.resId
  const fileName = cleanString(multiForward?.fileName) || xmlInfo.fileName

  const previewParts: string[] = []
  const push = (raw: unknown) => {
    const cleaned = cleanString(raw).replace(/\s+/g, ' ').trim()
    if (cleaned && !previewParts.includes(cleaned)) previewParts.push(cleaned)
  }
  push(multiForward?.title)
  if (Array.isArray(multiForward?.preview)) {
    for (const line of multiForward.preview.slice(0, MAX_PREVIEW_LINES)) push(line)
  } else if (typeof multiForward?.preview === 'string') {
    push(multiForward.preview)
  }
  push(multiForward?.summary)
  const rawPreview = previewParts.length
    ? previewParts.join(' | ')
    : xmlInfo.preview || cleanString(multiForward?.prompt)
  const preview = rawPreview.slice(0, MAX_PREVIEW_CHARS).trim()

  if (!resId && !preview) return
  const attrs: Record<string, string> = { id: resId }
  if (fileName) attrs.fileName = fileName
  if (preview) attrs.preview = preview
  return h('forward', attrs)
}

function buildFileElement(file: NTFileElement | undefined): h | undefined {
  if (!file) return
  const fileUuid = cleanString(file.fileUuid)
  const fileName = cleanString(file.fileName)
  const fileMd5 = cleanString(file.fileMd5)
  const filePath = cleanString(file.filePath)
  const src = HTTP_URL_REGEX.test(filePath) ? filePath : ''
  const sizeNum = Number(file.fileSize ?? 0)
  const size = Number.isFinite(sizeNum) && sizeNum > 0 ? String(sizeNum) : ''

  if (!fileUuid && !fileName && !src) return
  const attrs: Record<string, string> = {}
  if (src) attrs.src = src
  if (fileUuid) attrs.id = fileUuid
  if (fileName) attrs.title = fileName
  if (size) attrs.size = size
  if (fileMd5) attrs.md5 = fileMd5
  return h('file', attrs)
}

function buildStructLongMsgElement(structLong: NTStructLongMsgElement | undefined): h | undefined {
  if (!structLong) return
  const xmlContent = String(structLong.xmlContent ?? '').trim()
  const xmlInfo = extractMultiForwardXmlPreview(xmlContent)
  const resId = cleanString(structLong.resId) || xmlInfo.resId

  if (xmlInfo.isMultiMsg) {
    if (!resId && !xmlInfo.preview) return
    const attrs: Record<string, string> = { id: resId }
    if (xmlInfo.fileName) attrs.fileName = xmlInfo.fileName
    if (xmlInfo.preview) attrs.preview = xmlInfo.preview
    return h('forward', attrs)
  }
  if (!resId && !xmlContent) return
  const attrs: Record<string, string> = {}
  if (resId) attrs.id = resId
  if (xmlContent) attrs.data = xmlContent
  return h('ntqq:xml', attrs, xmlInfo.preview ? [h.text(xmlInfo.preview)] : [])
}

/**
 * Extracts elements omitted by `@luckylillia-dev/plugin-nt-protocol`'s `decodeElement()`
 * (`multiForwardMsgElement`, `fileElement`, `structLongMsgElement`).
 */
export function extractNTQQSupplementalElements(elements: readonly NTRawMessageElement[] | undefined): h[] {
  if (!Array.isArray(elements) || !elements.length) return []
  const out: h[] = []
  for (const element of elements) {
    if (!element) continue
    if (element.multiForwardMsgElement || element.elementType === NTQQ_ELEMENT_TYPE_MULTI_FORWARD) {
      const node = buildForwardElement(element.multiForwardMsgElement)
      if (node) out.push(node)
    } else if (element.fileElement || element.elementType === NTQQ_ELEMENT_TYPE_FILE) {
      const node = buildFileElement(element.fileElement)
      if (node) out.push(node)
    } else if (element.structLongMsgElement || element.elementType === NTQQ_ELEMENT_TYPE_STRUCT_LONG_MSG) {
      const node = buildStructLongMsgElement(element.structLongMsgElement)
      if (node) out.push(node)
    }
  }
  return out
}

/** Returns `true` when `elements` contains any non-reply element decoded by `plugin-nt-protocol`. */
export function hasNTQQNonReplyDecodableElements(elements: readonly NTRawMessageElement[] | undefined): boolean {
  if (!Array.isArray(elements) || !elements.length) return false
  for (const element of elements) {
    if (!element) continue
    if (element.textElement) {
      const atType = Number(element.textElement.atType ?? 0)
      if (atType === NTQQ_AT_TYPE_ALL || atType === NTQQ_AT_TYPE_ONE || Boolean(element.textElement.content)) {
        return true
      }
    }
    if (
      element.picElement
      || element.pttElement
      || element.videoElement
      || element.marketFaceElement
      || element.faceElement
      || element.arkElement
      || Boolean(element.markdownElement?.content)
      || Boolean(element.inlineKeyboardElement?.rows?.length)
    ) {
      return true
    }
  }
  return false
}

/** Returns `true` when `elements` contains any element (including reply) decoded by `plugin-nt-protocol`. */
export function hasNTQQDecodableElements(elements: readonly NTRawMessageElement[] | undefined): boolean {
  if (hasNTQQNonReplyDecodableElements(elements)) return true
  if (!Array.isArray(elements) || !elements.length) return false
  return elements.some(element => Boolean(element?.replyElement))
}

function hasTopLevelElementKind(nodes: readonly h[], kind: 'forward' | 'file' | 'xml'): boolean {
  for (const node of nodes) {
    if (node.type === 'quote') continue
    if (kind === 'forward') {
      if (
        node.type === 'forward'
        || node.type.endsWith(':forward')
        || (node.type === 'message' && node.attrs?.forward !== undefined)
      ) {
        return true
      }
    } else if (kind === 'file') {
      if (node.type === 'file') return true
    } else if (node.type === 'ntqq:xml' || node.type === 'xml') {
      return true
    }
    if (node.children?.length && hasTopLevelElementKind(node.children, kind)) return true
  }
  return false
}

/**
 * Appends supplemental elements to an existing Satori markup string only if equivalent elements
 * are not already present, ensuring forward compatibility when the protocol plugin adds support.
 */
export function enrichMessageContent(content: string | undefined, supplemental: readonly h[]): string {
  const base = content ?? ''
  if (!supplemental.length) return base
  const existing = base ? h.parse(base) : []
  const missing: h[] = []
  for (const element of supplemental) {
    const kind = element.type === 'forward' ? 'forward' : element.type === 'file' ? 'file' : 'xml'
    if (!hasTopLevelElementKind(existing, kind)) missing.push(element)
  }
  if (!missing.length) return base
  return base + missing.map(element => element.toString()).join('')
}

/**
 * Fills empty `<quote id="..."/>` elements when the quoted message's supplemental elements
 * (such as `<forward>` or `<file>`) were previously observed on `nt/message-created`.
 */
export function enrichEmptyQuoteElements(
  content: string | undefined,
  lookup: (quoteId: string) => readonly h[] | undefined,
): string {
  const base = content ?? ''
  if (!base.includes('<quote')) return base
  const elements = h.parse(base)
  let changed = false
  const updated = elements.map((element) => {
    if (element.type !== 'quote' || element.children.length > 0) return element
    const quoteId = cleanString(element.attrs?.id)
    if (!quoteId) return element
    const cached = lookup(quoteId)
    if (!cached?.length) return element
    changed = true
    return h('quote', element.attrs, [...cached])
  })
  return changed ? updated.map(element => element.toString()).join('') : base
}

function extractExternalEventDedupeKey(bot: Bot, event: NeutralEvent): string | undefined {
  if (event.type === 'friend-added') {
    const userId = cleanString(event.user?.id)
    return userId ? `friend-added|${bot.sid}|${userId}` : undefined
  }
  if (event.type === 'friend-deleted') {
    const userId = cleanString(event.user?.id)
    return userId ? `friend-deleted|${bot.sid}|${userId}` : undefined
  }
  if (event.type !== 'internal') return

  const rawType = cleanString(event._type).toLowerCase()
  const payload = isRecord(event._data) ? event._data : undefined
  const isPoke = rawType.includes('poke')
    || rawType.includes('nudge')
    || cleanString(payload?.sub_type).toLowerCase() === 'poke'
  if (isPoke) {
    const senderId = cleanString(
      payload?.user_id ?? payload?.sender_id ?? payload?.operator_id ?? event.operator?.id ?? event.user?.id,
    )
    const targetId = cleanString(payload?.target_id ?? payload?.targetId ?? event.user?.id)
    const groupId = cleanString(payload?.group_id ?? event.guild?.id)
    const channelId = cleanString(event.channel?.id)
    const directPeer = channelId.startsWith('private:')
      ? channelId.slice('private:'.length)
      : (senderId === bot.selfId ? targetId : senderId)
    const scope = groupId || (directPeer ? `direct:${directPeer}` : '')
    if (scope && senderId && targetId) return `poke|${bot.sid}|${scope}|${senderId}|${targetId}`
    return
  }

  if (!rawType.startsWith('ntqq/')) return
  const groupId = cleanString(payload?.group_id ?? payload?.groupCode ?? event.guild?.id)
  const userId = cleanString(
    payload?.user_id ?? payload?.targetUin ?? payload?.memberUin ?? payload?.uin ?? event.user?.id,
  )
  const channelId = cleanString(event.channel?.id)
  switch (rawType) {
    case 'ntqq/group-disband':
      return groupId ? `internal|${bot.sid}|${rawType}|${groupId}` : undefined
    case 'ntqq/group-admin-changed': {
      const isSet = payload?.isSet !== undefined ? Boolean(payload.isSet) : cleanString(payload?.sub_type) === 'set'
      return groupId && userId ? `internal|${bot.sid}|${rawType}|${groupId}|${userId}|${isSet ? 1 : 0}` : undefined
    }
    case 'ntqq/group-mute':
      return groupId && userId
        ? `internal|${bot.sid}|${rawType}|${groupId}|${userId}|${Number(payload?.duration ?? 0)}`
        : undefined
    case 'ntqq/group-whole-mute': {
      const isMute = payload?.isMute !== undefined
        ? Boolean(payload.isMute)
        : payload?.is_mute !== undefined
          ? Boolean(payload.is_mute)
          : cleanString(payload?.sub_type) === 'ban'
      return groupId ? `internal|${bot.sid}|${rawType}|${groupId}|${isMute ? 1 : 0}` : undefined
    }
    case 'ntqq/group-essence-message-changed': {
      const msgId = cleanString(payload?.message_id ?? event.message?.id)
      const isSet = payload?.isSet !== undefined ? Boolean(payload.isSet) : cleanString(payload?.sub_type) === 'add'
      return groupId && msgId ? `internal|${bot.sid}|${rawType}|${groupId}|${msgId}|${isSet ? 1 : 0}` : undefined
    }
    case 'ntqq/group-member-card-name-changed': {
      const card = String(payload?.newCardName ?? payload?.card_new ?? '')
      return groupId && userId ? `internal|${bot.sid}|${rawType}|${groupId}|${userId}|${card}` : undefined
    }
    case 'ntqq/group-member-special-title-changed': {
      const title = String(payload?.newSpecialTitle ?? payload?.title ?? '')
      return groupId && userId ? `internal|${bot.sid}|${rawType}|${groupId}|${userId}|${title}` : undefined
    }
    case 'ntqq/profile-like':
      return userId ? `internal|${bot.sid}|${rawType}|${userId}|${Number(payload?.times ?? 1)}` : undefined
    case 'ntqq/pin-changed': {
      const isPinned = payload?.isPinned !== undefined ? Boolean(payload.isPinned) : Boolean(payload?.is_pinned)
      return channelId ? `internal|${bot.sid}|${rawType}|${channelId}|${isPinned ? 1 : 0}` : undefined
    }
    default:
      return undefined
  }
}

/**
 * Bridges NTQQ Cordis events and message elements dropped by `@luckylillia-dev/plugin-nt-protocol`'s
 * universal converter onto `BotsService` so every plugin and Satori client receives them without
 * needing per-plugin workarounds. Deduplicates cross-source with any future protocol-side support.
 */
export class NTQQEventBridge {
  private readonly pendingSupplemental = new Map<string, PendingSupplemental>()
  private readonly recentSupplementalByMsgId = new Map<string, PendingSupplemental>()
  private readonly replyFallbackTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly bridgedMessageIds = new Map<string, number>()
  private readonly externalMessageIds = new Map<string, number>()
  private readonly bridgedEventKeys = new Map<string, number>()
  private readonly externalEventKeys = new Map<string, number>()
  private sn = 0
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly bots: Bots,
    private readonly dispatchBridged: (bot: Bot, event: NeutralEvent) => Promise<void>,
  ) {
    const bus = ctx as unknown as EventBus
    const bind = <T>(name: string, handler: (data: T) => void | Promise<void>) => {
      bus.on(name, async (data: T) => {
        if (this.disposed || !data) return
        try {
          await handler(data)
        } catch (error) {
          this.ctx.logger('bots').warn(`NTQQ bridge failed for ${name}:`, error)
        }
      })
    }

    bind<NTMessageCreatedEvent>('nt/message-created', data => this.onMessageCreated(data))
    bind<NTGroupNudgeEvent>('nt/group-nudge', data => this.onGroupNudge(data))
    bind<NTFriendNudgeEvent>('nt/friend-nudge', data => this.onFriendNudge(data))
    bind<NTFriendAddedEvent>('nt/friend-added', data => this.onFriendChange(data, 'friend-added'))
    bind<NTFriendRemovedEvent>('nt/friend-removed', data => this.onFriendChange(data, 'friend-deleted'))
    bind<NTGroupDisbandEvent>('nt/group-disband', data => this.onGroupDisband(data))
    bind<NTGroupAdminChangedEvent>('nt/group-admin-changed', data => this.onGroupAdminChanged(data))
    bind<NTGroupMuteEvent>('nt/group-mute', data => this.onGroupMute(data))
    bind<NTGroupWholeMuteEvent>('nt/group-whole-mute', data => this.onGroupWholeMute(data))
    bind<NTGroupEssenceMessageChangedEvent>('nt/group-essence-message-changed', data =>
      this.onGroupEssenceChanged(data),
    )
    bind<NTGroupMemberCardNameChangedEvent>('nt/group-member-card-name-changed', data =>
      this.onGroupMemberCardChanged(data),
    )
    bind<NTGroupMemberSpecialTitleChangedEvent>('nt/group-member-special-title-changed', data =>
      this.onGroupMemberTitleChanged(data),
    )
    bind<NTProfileLikeEvent>('nt/profile-like', data => this.onProfileLike(data))
    bind<NTPinChangedEvent>('nt/pin-changed', data => this.onPinChanged(data))
  }

  dispose(): void {
    this.disposed = true
    for (const timer of this.replyFallbackTimers.values()) clearTimeout(timer)
    this.replyFallbackTimers.clear()
    this.pendingSupplemental.clear()
    this.recentSupplementalByMsgId.clear()
    this.bridgedMessageIds.clear()
    this.externalMessageIds.clear()
    this.bridgedEventKeys.clear()
    this.externalEventKeys.clear()
  }

  /**
   * Runs before every external `ctx.bots.dispatch(bot, event)`:
   * - Deduplicates NTQQ messages/events already bridged from `nt/*`.
   * - Enriches mixed NTQQ messages with any supplemental elements dropped by `plugin-nt-protocol`.
   */
  beforeDispatch(bot: Bot, event: NeutralEvent): NeutralEvent | undefined {
    if (normalizePlatform(bot.platform) !== 'ntqq') return event

    const now = Date.now()
    if (event.type === 'message-created') {
      const messageId = cleanString(event.message?.id)
      const msgKey = messageId ? `${bot.sid}|${messageId}` : undefined

      if (msgKey) {
        if (consumeRecent(this.bridgedMessageIds, msgKey, MESSAGE_DEDUPE_TTL_MS, now)) {
          return undefined
        }
        setBounded(this.externalMessageIds, msgKey, now)
        this.cancelReplyFallback(msgKey)
      }

      let content = event.message?.content ?? ''
      if (msgKey) {
        const pending = this.pendingSupplemental.get(msgKey)
        if (pending) {
          this.pendingSupplemental.delete(msgKey)
          if (now - pending.at <= PENDING_SUPPLEMENTAL_TTL_MS) {
            content = enrichMessageContent(content, pending.elements)
          }
        }
      }

      content = enrichEmptyQuoteElements(content, (quoteId) => {
        const entry = this.recentSupplementalByMsgId.get(`${bot.sid}|${quoteId}`)
        if (!entry) return undefined
        if (now - entry.at > QUOTE_CACHE_TTL_MS) {
          this.recentSupplementalByMsgId.delete(`${bot.sid}|${quoteId}`)
          return undefined
        }
        return entry.elements
      })

      if (content === (event.message?.content ?? '')) return event
      return {
        ...event,
        message: {
          ...event.message,
          content,
        },
      }
    }

    const dedupeKey = extractExternalEventDedupeKey(bot, event)
    if (!dedupeKey) return event
    if (consumeRecent(this.bridgedEventKeys, dedupeKey, CROSS_SOURCE_EVENT_DEDUPE_MS, now)) {
      return undefined
    }
    setBounded(this.externalEventKeys, dedupeKey, now)
    return event
  }

  private protocolSelfId(): string {
    const protocol = (this.ctx as unknown as { qqProtocol?: { selfInfo?: { uin?: unknown } } }).qqProtocol
    return normalizeUin(protocol?.selfInfo?.uin)
  }

  private findBot(preferredSelfIds: readonly (string | undefined)[] = [], excludeSelfId?: string): Bot | undefined {
    const ntqqBots: Bot[] = []
    for (const bot of this.bots) {
      if (normalizePlatform(bot.platform) === 'ntqq') ntqqBots.push(bot)
    }
    if (!ntqqBots.length) return
    if (ntqqBots.length === 1) return ntqqBots[0]

    const protocolSelfId = this.protocolSelfId()
    if (protocolSelfId) {
      const matched = ntqqBots.find(bot => bot.selfId === protocolSelfId)
      if (matched) return matched
    }
    for (const id of preferredSelfIds) {
      if (!id) continue
      const matched = ntqqBots.find(bot => bot.selfId === id)
      if (matched) return matched
    }
    if (excludeSelfId) {
      const other = ntqqBots.find(bot => bot.selfId !== excludeSelfId)
      if (other) return other
    }
    return ntqqBots[0]
  }

  private loginOf(bot: Bot) {
    return { sn: 1, user: bot.user ?? { id: bot.selfId }, platform: bot.platform }
  }

  private baseEvent(bot: Bot, type: NeutralEvent['type'], fields: Partial<NeutralEvent>): NeutralEvent {
    return {
      sn: ++this.sn,
      type,
      self_id: bot.selfId,
      platform: bot.platform,
      timestamp: Date.now(),
      login: this.loginOf(bot),
      ...fields,
    }
  }

  private async emitBridgedEvent(bot: Bot, event: NeutralEvent, dedupeKey: string): Promise<void> {
    const now = Date.now()
    if (consumeRecent(this.externalEventKeys, dedupeKey, CROSS_SOURCE_EVENT_DEDUPE_MS, now)) return
    setBounded(this.bridgedEventKeys, dedupeKey, now)
    await this.dispatchBridged(bot, event)
  }

  private cancelReplyFallback(msgKey: string): void {
    const timer = this.replyFallbackTimers.get(msgKey)
    if (!timer) return
    clearTimeout(timer)
    this.replyFallbackTimers.delete(msgKey)
  }

  private buildMessageEvent(
    bot: Bot,
    raw: NTRawMessage,
    elements: readonly h[],
    routing: { guildId?: string; channelId?: string; isDirect: boolean },
    messageId: string | undefined,
  ): NeutralEvent | undefined {
    const userId = normalizeUin(raw.senderUin)
    if (!userId || !routing.channelId || !elements.length) return

    const now = Date.now()
    const rawMsgTime = Number(raw.msgTime ?? 0)
    const createdAt = Number.isFinite(rawMsgTime) && rawMsgTime > 0
      ? (rawMsgTime < EPOCH_MS_THRESHOLD ? rawMsgTime * 1000 : rawMsgTime)
      : now

    const userNick = cleanString(raw.sendNickName)
    const groupNick = routing.isDirect ? '' : cleanString(raw.sendMemberName)
    const peerName = cleanString(raw.peerName)

    const user: NeutralUser = {
      id: userId,
      ...(userNick ? { name: userNick } : {}),
      avatar: `http://q.qlogo.cn/headimg_dl?dst_uin=${userId}&spec=640`,
      is_bot: isRobotUin(userId),
    }

    return this.baseEvent(bot, 'message-created', {
      timestamp: now,
      user,
      ...(routing.guildId
        ? {
            guild: {
              id: routing.guildId,
              ...(peerName ? { name: peerName } : {}),
              avatar: `https://p.qlogo.cn/gh/${routing.guildId}/${routing.guildId}/640`,
            },
            member: {
              user,
              ...(groupNick ? { nick: groupNick } : {}),
            },
          }
        : {}),
      channel: {
        id: routing.channelId,
        ...(peerName ? { name: peerName } : {}),
        type: routing.isDirect ? Channel.Type.DIRECT : Channel.Type.TEXT,
      },
      message: {
        ...(messageId ? { id: messageId } : {}),
        content: elements.map(element => element.toString()).join(''),
        created_at: createdAt,
      },
    })
  }

  private async onMessageCreated(data: NTMessageCreatedEvent): Promise<void> {
    const raw = data.message
    if (!raw) return

    const supplemental = extractNTQQSupplementalElements(raw.elements)
    if (!supplemental.length) return

    const senderId = normalizeUin(raw.senderUin)
    if (!senderId) return

    const routing = resolveNTQQChannelRouting(raw)
    if (!routing.channelId) return

    const bot = this.findBot([], senderId)
    if (!bot) return

    const messageId = encodeNTQQMessageId(raw.chatType, raw.peerUid || routing.guildId, raw.msgSeq)
      ?? (cleanString(raw.msgId) || undefined)
    const msgKey = messageId ? `${bot.sid}|${messageId}` : undefined
    const now = Date.now()
    if (msgKey) {
      setBounded(this.recentSupplementalByMsgId, msgKey, { elements: supplemental, at: now })
    }

    if (hasNTQQDecodableElements(raw.elements)) {
      if (!msgKey || hasRecent(this.externalMessageIds, msgKey, MESSAGE_DEDUPE_TTL_MS, now)) return
      setBounded(this.pendingSupplemental, msgKey, { elements: supplemental, at: now })

      // A reply element can fail lookup in plugin-nt-protocol, causing it to drop the entire message.
      // When reply is the only other element, fall back to dispatching the supplemental elements if
      // the protocol never dispatches within the grace window.
      if (!hasNTQQNonReplyDecodableElements(raw.elements)) {
        this.cancelReplyFallback(msgKey)
        const timer = setTimeout(() => {
          this.replyFallbackTimers.delete(msgKey)
          if (this.disposed) return
          const pending = this.pendingSupplemental.get(msgKey)
          if (!pending) return
          this.pendingSupplemental.delete(msgKey)
          const current = Date.now()
          if (
            hasRecent(this.externalMessageIds, msgKey, MESSAGE_DEDUPE_TTL_MS, current)
            || hasRecent(this.bridgedMessageIds, msgKey, MESSAGE_DEDUPE_TTL_MS, current)
          ) {
            return
          }
          const elements = [...pending.elements]
          const reply = raw.elements?.find(element => element?.replyElement)?.replyElement
          const replyId = reply && raw.chatType === NTQQ_CHAT_TYPE_GROUP
            ? encodeNTQQMessageId(raw.chatType, raw.peerUid || routing.guildId, reply.replyMsgSeq)
            : undefined
          if (replyId) elements.unshift(h('quote', { id: replyId }))

          const event = this.buildMessageEvent(bot, raw, elements, routing, messageId)
          if (!event) return
          setBounded(this.bridgedMessageIds, msgKey, current)
          void this.dispatchBridged(bot, event).catch(error => {
            this.ctx.logger('bots').warn('NTQQ bridge reply-fallback dispatch failed:', error)
          })
        }, REPLY_FALLBACK_TIMEOUT_MS)
        timer.unref?.()
        this.replyFallbackTimers.set(msgKey, timer)
      }
      return
    }

    if (
      msgKey
      && (hasRecent(this.externalMessageIds, msgKey, MESSAGE_DEDUPE_TTL_MS, now)
        || hasRecent(this.bridgedMessageIds, msgKey, MESSAGE_DEDUPE_TTL_MS, now))
    ) {
      return
    }

    const event = this.buildMessageEvent(bot, raw, supplemental, routing, messageId)
    if (!event) return
    if (msgKey) setBounded(this.bridgedMessageIds, msgKey, now)
    await this.dispatchBridged(bot, event)
  }

  private async onGroupNudge(data: NTGroupNudgeEvent): Promise<void> {
    const groupId = normalizeUin(data.groupCode)
    const senderId = normalizeUin(data.senderUin)
    const receiverId = normalizeUin(data.receiverUin)
    if (!groupId || !senderId || !receiverId) return

    const bot = this.findBot([receiverId, senderId])
    if (!bot) return

    const action = cleanString(data.displayAction)
    const suffix = cleanString(data.displaySuffix)
    const actionImgUrl = cleanString(data.displayActionImgUrl)

    const event = this.baseEvent(bot, 'internal', {
      guild: { id: groupId },
      channel: { id: groupId, type: Channel.Type.TEXT },
      user: { id: receiverId },
      member: { user: { id: receiverId } },
      operator: { id: senderId },
      _type: 'ntqq/group-nudge',
      _data: {
        ...data,
        notice_type: 'notify',
        sub_type: 'poke',
        group_id: groupId,
        user_id: senderId,
        sender_id: senderId,
        operator_id: senderId,
        target_id: receiverId,
        action,
        suffix,
        ...(actionImgUrl ? { action_img_url: actionImgUrl } : {}),
      },
    })
    await this.emitBridgedEvent(bot, event, `poke|${bot.sid}|${groupId}|${senderId}|${receiverId}`)
  }

  private async onFriendNudge(data: NTFriendNudgeEvent): Promise<void> {
    const friendId = normalizeUin(data.uin)
    if (!friendId) return

    const bot = this.findBot([], friendId)
    if (!bot) return

    const senderId = data.isSelfSend ? bot.selfId : friendId
    const targetId = data.isSelfReceive ? bot.selfId : friendId
    const action = cleanString(data.displayAction)
    const suffix = cleanString(data.displaySuffix)
    const actionImgUrl = cleanString(data.displayActionImgUrl)

    const event = this.baseEvent(bot, 'internal', {
      channel: { id: `private:${friendId}`, type: Channel.Type.DIRECT },
      user: { id: targetId },
      operator: { id: senderId },
      _type: 'ntqq/friend-nudge',
      _data: {
        ...data,
        notice_type: 'notify',
        sub_type: 'poke',
        user_id: senderId,
        sender_id: senderId,
        operator_id: senderId,
        target_id: targetId,
        action,
        suffix,
        ...(actionImgUrl ? { action_img_url: actionImgUrl } : {}),
      },
    })
    await this.emitBridgedEvent(bot, event, `poke|${bot.sid}|direct:${friendId}|${senderId}|${targetId}`)
  }

  private async onFriendChange(
    data: NTFriendAddedEvent | NTFriendRemovedEvent,
    type: 'friend-added' | 'friend-deleted',
  ): Promise<void> {
    const userId = normalizeUin(data.uin)
    if (!userId) return

    const bot = this.findBot([], userId)
    if (!bot) return

    const event = this.baseEvent(bot, type, {
      user: { id: userId },
      channel: { id: `private:${userId}`, type: Channel.Type.DIRECT },
    })
    await this.emitBridgedEvent(bot, event, `${type}|${bot.sid}|${userId}`)
  }

  private async onGroupDisband(data: NTGroupDisbandEvent): Promise<void> {
    const groupId = normalizeUin(data.groupCode)
    if (!groupId) return
    const bot = this.findBot()
    if (!bot) return

    const operatorId = normalizeUin(data.operatorUin)
    const event = this.baseEvent(bot, 'internal', {
      guild: { id: groupId },
      channel: { id: groupId, type: Channel.Type.TEXT },
      ...(operatorId ? { operator: { id: operatorId } } : {}),
      _type: 'ntqq/group-disband',
      _data: {
        ...data,
        notice_type: 'group_dismiss',
        group_id: groupId,
        ...(operatorId ? { user_id: operatorId, operator_id: operatorId } : {}),
      },
    })
    await this.emitBridgedEvent(bot, event, `internal|${bot.sid}|ntqq/group-disband|${groupId}`)
  }

  private async onGroupAdminChanged(data: NTGroupAdminChangedEvent): Promise<void> {
    const groupId = normalizeUin(data.groupCode)
    const targetId = normalizeUin(data.targetUin)
    if (!groupId || !targetId) return
    const bot = this.findBot([targetId])
    if (!bot) return

    const operatorId = normalizeUin(data.operatorUin)
    const isSet = Boolean(data.isSet)
    const event = this.baseEvent(bot, 'internal', {
      guild: { id: groupId },
      channel: { id: groupId, type: Channel.Type.TEXT },
      user: { id: targetId },
      member: {
        user: { id: targetId },
        roles: [{ id: isSet ? '3' : '2', name: isSet ? 'admin' : 'member' }],
      },
      ...(operatorId ? { operator: { id: operatorId } } : {}),
      _type: 'ntqq/group-admin-changed',
      _data: {
        ...data,
        notice_type: 'group_admin',
        sub_type: isSet ? 'set' : 'unset',
        group_id: groupId,
        user_id: targetId,
        ...(operatorId ? { operator_id: operatorId } : {}),
      },
    })
    await this.emitBridgedEvent(
      bot,
      event,
      `internal|${bot.sid}|ntqq/group-admin-changed|${groupId}|${targetId}|${isSet ? 1 : 0}`,
    )
  }

  private async onGroupMute(data: NTGroupMuteEvent): Promise<void> {
    const groupId = normalizeUin(data.groupCode)
    const memberId = normalizeUin(data.memberUin)
    if (!groupId || !memberId) return
    const bot = this.findBot([memberId])
    if (!bot) return

    const operatorId = normalizeUin(data.operatorUin)
    const duration = Number(data.duration ?? 0)
    const event = this.baseEvent(bot, 'internal', {
      guild: { id: groupId },
      channel: { id: groupId, type: Channel.Type.TEXT },
      user: { id: memberId },
      member: { user: { id: memberId } },
      ...(operatorId ? { operator: { id: operatorId } } : {}),
      _type: 'ntqq/group-mute',
      _data: {
        ...data,
        notice_type: 'group_ban',
        sub_type: duration > 0 ? 'ban' : 'lift_ban',
        group_id: groupId,
        user_id: memberId,
        ...(operatorId ? { operator_id: operatorId } : {}),
        duration,
      },
    })
    await this.emitBridgedEvent(bot, event, `internal|${bot.sid}|ntqq/group-mute|${groupId}|${memberId}|${duration}`)
  }

  private async onGroupWholeMute(data: NTGroupWholeMuteEvent): Promise<void> {
    const groupId = normalizeUin(data.groupCode)
    if (!groupId) return
    const bot = this.findBot()
    if (!bot) return

    const operatorId = normalizeUin(data.operatorUin)
    const isMute = Boolean(data.isMute)
    const event = this.baseEvent(bot, 'internal', {
      guild: { id: groupId },
      channel: { id: groupId, type: Channel.Type.TEXT },
      ...(operatorId ? { operator: { id: operatorId } } : {}),
      _type: 'ntqq/group-whole-mute',
      _data: {
        ...data,
        notice_type: 'group_ban',
        sub_type: isMute ? 'ban' : 'lift_ban',
        group_id: groupId,
        ...(operatorId ? { operator_id: operatorId } : {}),
        is_mute: isMute,
      },
    })
    await this.emitBridgedEvent(bot, event, `internal|${bot.sid}|ntqq/group-whole-mute|${groupId}|${isMute ? 1 : 0}`)
  }

  private async onGroupEssenceChanged(data: NTGroupEssenceMessageChangedEvent): Promise<void> {
    const groupId = normalizeUin(data.groupCode)
    if (!groupId) return
    const bot = this.findBot()
    if (!bot) return

    const senderId = normalizeUin(data.senderUin)
    const operatorId = normalizeUin(data.operatorUin)
    const isSet = Boolean(data.isSet)
    const messageId = encodeNTQQMessageId(NTQQ_CHAT_TYPE_GROUP, groupId, data.msgSeq)
      ?? (cleanString(data.msgId) || undefined)
    const event = this.baseEvent(bot, 'internal', {
      guild: { id: groupId },
      channel: { id: groupId, type: Channel.Type.TEXT },
      ...(senderId ? { user: { id: senderId } } : {}),
      ...(operatorId ? { operator: { id: operatorId } } : {}),
      ...(messageId ? { message: { id: messageId } } : {}),
      _type: 'ntqq/group-essence-message-changed',
      _data: {
        ...data,
        notice_type: 'essence',
        sub_type: isSet ? 'add' : 'delete',
        group_id: groupId,
        ...(senderId ? { sender_id: senderId } : {}),
        ...(operatorId ? { operator_id: operatorId } : {}),
        ...(messageId ? { message_id: messageId } : {}),
      },
    })
    await this.emitBridgedEvent(
      bot,
      event,
      `internal|${bot.sid}|ntqq/group-essence-message-changed|${groupId}|${messageId ?? ''}|${isSet ? 1 : 0}`,
    )
  }

  private async onGroupMemberCardChanged(data: NTGroupMemberCardNameChangedEvent): Promise<void> {
    const groupId = normalizeUin(data.groupCode)
    const userId = normalizeUin(data.uin)
    if (!groupId || !userId) return
    const bot = this.findBot([userId])
    if (!bot) return

    const oldCard = String(data.oldCardName ?? '')
    const newCard = String(data.newCardName ?? '')
    const event = this.baseEvent(bot, 'internal', {
      guild: { id: groupId },
      channel: { id: groupId, type: Channel.Type.TEXT },
      user: { id: userId },
      member: { user: { id: userId }, nick: newCard },
      _type: 'ntqq/group-member-card-name-changed',
      _data: {
        ...data,
        notice_type: 'group_card',
        group_id: groupId,
        user_id: userId,
        card_old: oldCard,
        card_new: newCard,
      },
    })
    await this.emitBridgedEvent(
      bot,
      event,
      `internal|${bot.sid}|ntqq/group-member-card-name-changed|${groupId}|${userId}|${newCard}`,
    )
  }

  private async onGroupMemberTitleChanged(data: NTGroupMemberSpecialTitleChangedEvent): Promise<void> {
    const groupId = normalizeUin(data.groupCode)
    const userId = normalizeUin(data.uin)
    if (!groupId || !userId) return
    const bot = this.findBot([userId])
    if (!bot) return

    const title = String(data.newSpecialTitle ?? '')
    const event = this.baseEvent(bot, 'internal', {
      guild: { id: groupId },
      channel: { id: groupId, type: Channel.Type.TEXT },
      user: { id: userId },
      member: { user: { id: userId } },
      _type: 'ntqq/group-member-special-title-changed',
      _data: {
        ...data,
        notice_type: 'notify',
        sub_type: 'title',
        group_id: groupId,
        user_id: userId,
        title,
      },
    })
    await this.emitBridgedEvent(
      bot,
      event,
      `internal|${bot.sid}|ntqq/group-member-special-title-changed|${groupId}|${userId}|${title}`,
    )
  }

  private async onProfileLike(data: NTProfileLikeEvent): Promise<void> {
    const userId = normalizeUin(data.uin)
    if (!userId) return
    const bot = this.findBot([], userId)
    if (!bot) return

    const nick = cleanString(data.nick)
    const times = Number(data.times ?? 1)
    const event = this.baseEvent(bot, 'internal', {
      user: { id: userId, ...(nick ? { name: nick } : {}) },
      channel: { id: `private:${userId}`, type: Channel.Type.DIRECT },
      _type: 'ntqq/profile-like',
      _data: {
        ...data,
        notice_type: 'notify',
        sub_type: 'profile_like',
        operator_id: userId,
        ...(nick ? { operator_nick: nick } : {}),
        times,
      },
    })
    await this.emitBridgedEvent(bot, event, `internal|${bot.sid}|ntqq/profile-like|${userId}|${times}`)
  }

  private async onPinChanged(data: NTPinChangedEvent): Promise<void> {
    const routing = resolveNTQQChannelRouting(data)
    if (!routing.channelId) return
    const bot = this.findBot()
    if (!bot) return

    const isPinned = Boolean(data.isPinned)
    const event = this.baseEvent(bot, 'internal', {
      ...(routing.guildId ? { guild: { id: routing.guildId } } : {}),
      channel: {
        id: routing.channelId,
        type: routing.isDirect ? Channel.Type.DIRECT : Channel.Type.TEXT,
      },
      _type: 'ntqq/pin-changed',
      _data: {
        ...data,
        is_pinned: isPinned,
      },
    })
    await this.emitBridgedEvent(
      bot,
      event,
      `internal|${bot.sid}|ntqq/pin-changed|${routing.channelId}|${isPinned ? 1 : 0}`,
    )
  }
}
