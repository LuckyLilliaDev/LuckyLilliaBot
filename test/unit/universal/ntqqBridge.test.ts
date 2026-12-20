import h from '@satorijs/element'
import { Channel } from '@satorijs/protocol'
import { Context, Service } from 'cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot, NeutralEvent, Session } from '@luckylillia-dev/plugin-sdk'
import BotsService, { type Place } from '@/universal/bots'
import {
  decodeHtmlEntities,
  encodeNTQQMessageId,
  enrichEmptyQuoteElements,
  enrichMessageContent,
  extractMultiForwardXmlPreview,
  extractNTQQSupplementalElements,
  hasNTQQDecodableElements,
  hasNTQQNonReplyDecodableElements,
  resolveNTQQChannelRouting,
} from '@/universal/ntqqBridge'
import SatoriAdapter from '@/plugin/internal/adapter/satori/adapter'

const SAMPLE_FORWARD_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<msg serviceID="35" templateID="1" action="viewMultiMsg" brief="[聊天记录]"
  m_resid="res-xml-001" m_fileName="MultiMsg" tSum="2">
  <item layout="1">
    <title size="34">群聊的聊天记录</title>
    <title size="26">阿明: 周六去露营吗 &amp; 带帐篷</title>
    <title size="26">小雪: [图片]</title>
    <summary size="26">查看2条转发消息</summary>
  </item>
</msg>`

function makeNtBot(selfId = '3485296518', platform = 'ntqq'): Bot {
  return {
    platform,
    selfId,
    sid: `${platform}:${selfId}`,
    status: 1,
    features: ['message.face', 'message.forward', 'message.proactive', 'guild.plain'],
    user: { id: selfId, name: 'TestNTBot' },
    sendMessage: vi.fn(async () => []),
  }
}

async function emitNT(ctx: Context, name: string, payload: unknown) {
  await (ctx as unknown as { parallel(event: string, data: unknown): Promise<void> }).parallel(name, payload)
}

describe('NTQQ bridge helpers', () => {
  it('encodes canonical NTQQ message IDs and resolves channel routing', () => {
    expect(encodeNTQQMessageId(2, '595858270', 157421)).toBe('2|595858270|157421')
    expect(encodeNTQQMessageId(1, 'u_abc', 42)).toBe('1|u_abc|42')
    expect(encodeNTQQMessageId(undefined, '595858270', 1)).toBeUndefined()
    expect(encodeNTQQMessageId(2, '', 1)).toBeUndefined()

    expect(resolveNTQQChannelRouting({ chatType: 2, peerUid: '595858270', peerUin: 595858270 })).toEqual({
      guildId: '595858270',
      channelId: '595858270',
      isDirect: false,
    })
    expect(resolveNTQQChannelRouting({ chatType: 1, peerUin: 20002, senderUin: 20002 })).toEqual({
      channelId: 'private:20002',
      isDirect: true,
    })
    // peerUin=0 falls back to senderUin
    expect(resolveNTQQChannelRouting({ chatType: 1, peerUin: 0, senderUin: 20002 })).toEqual({
      channelId: 'private:20002',
      isDirect: true,
    })
  })

  it('extracts MultiMsg XML previews and supplemental elements (forward, file, structLongMsg)', () => {
    const xmlInfo = extractMultiForwardXmlPreview(SAMPLE_FORWARD_XML)
    expect(xmlInfo.isMultiMsg).toBe(true)
    expect(xmlInfo.resId).toBe('res-xml-001')
    expect(xmlInfo.fileName).toBe('MultiMsg')
    expect(xmlInfo.preview).toContain('群聊的聊天记录')
    expect(xmlInfo.preview).toContain('阿明: 周六去露营吗 & 带帐篷')
    expect(xmlInfo.preview).toContain('查看2条转发消息')

    const supplemental = extractNTQQSupplementalElements([
      {
        elementType: 16,
        multiForwardMsgElement: { resId: '', fileName: '', xmlContent: SAMPLE_FORWARD_XML },
      },
      {
        elementType: 3,
        fileElement: { fileUuid: 'file-uuid-1', fileName: 'report.pdf', fileSize: 4096, fileMd5: 'deadbeef' },
      },
      {
        elementType: 13,
        structLongMsgElement: { resId: 'long-1', xmlContent: '<msg><title>长消息标题</title></msg>' },
      },
    ])
    expect(supplemental).toHaveLength(3)
    expect(supplemental[0].type).toBe('forward')
    expect(supplemental[0].attrs).toMatchObject({ id: 'res-xml-001', fileName: 'MultiMsg' })
    expect(supplemental[1].type).toBe('file')
    expect(supplemental[1].attrs).toMatchObject({
      id: 'file-uuid-1',
      title: 'report.pdf',
      size: '4096',
      md5: 'deadbeef',
    })
    expect(supplemental[2].type).toBe('ntqq:xml')
    expect(supplemental[2].attrs.id).toBe('long-1')
    expect(supplemental[2].children[0]?.attrs.content).toBe('长消息标题')
  })

  it('distinguishes standalone supplemental messages from decodable or reply-only ones', () => {
    const forwardOnly = [{ elementType: 16, multiForwardMsgElement: { resId: 'r1' } }]
    const fileOnly = [{ elementType: 3, fileElement: { fileUuid: 'f1', fileName: 'a.txt' } }]
    const replyAndForward = [{ elementType: 7, replyElement: { replyMsgSeq: 10 } }, ...forwardOnly]
    const textAndForward = [{ elementType: 1, textElement: { atType: 0, content: 'hi' } }, ...forwardOnly]
    const unknownAtType = [{ elementType: 1, textElement: { atType: 3, content: 'ignored' } }, ...forwardOnly]
    const atAll = [{ elementType: 1, textElement: { atType: 1, content: '' } }]
    const atOne = [{ elementType: 1, textElement: { atType: 2, atUin: 123, content: '' } }]

    expect(hasNTQQDecodableElements(forwardOnly)).toBe(false)
    expect(hasNTQQDecodableElements(fileOnly)).toBe(false)
    expect(hasNTQQDecodableElements(replyAndForward)).toBe(true)
    expect(hasNTQQNonReplyDecodableElements(replyAndForward)).toBe(false)
    expect(hasNTQQDecodableElements(textAndForward)).toBe(true)
    expect(hasNTQQNonReplyDecodableElements(textAndForward)).toBe(true)
    expect(hasNTQQNonReplyDecodableElements(unknownAtType)).toBe(false)
    expect(hasNTQQDecodableElements(unknownAtType)).toBe(false)
    expect(hasNTQQNonReplyDecodableElements(atAll)).toBe(true)
    expect(hasNTQQNonReplyDecodableElements(atOne)).toBe(true)
  })

  it('decodes entities in a single pass, bounds oversized XML, and skips h.parse on non-empty quotes', () => {
    expect(decodeHtmlEntities('plain text')).toBe('plain text')
    expect(decodeHtmlEntities('a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39;&#44;&#91;x&#93;')).toBe(
      'a & b <c> "d" \'e\',[x]',
    )

    const hugeXml = `<msg serviceID="35" m_resid="res-big">${'x'.repeat(100_000)}<title>ignored</title></msg>`
    const parsed = extractMultiForwardXmlPreview(hugeXml)
    expect(parsed.isMultiMsg).toBe(true)
    expect(parsed.resId).toBe('res-big')
    expect(parsed.preview).toBe('')

    const parseSpy = vi.spyOn(h, 'parse')
    try {
      expect(enrichEmptyQuoteElements('普通消息', () => [h('forward', { id: 'r1' })])).toBe('普通消息')
      expect(enrichEmptyQuoteElements('<quote id="2|1|1">已有内容</quote>看看', () => [h('forward', { id: 'r1' })])).toBe(
        '<quote id="2|1|1">已有内容</quote>看看',
      )
      expect(parseSpy).not.toHaveBeenCalled()

      expect(
        enrichEmptyQuoteElements('<quote id="2|1|1"></quote>看看', () => [h('forward', { id: 'r1' })]),
      ).toBe('<quote id="2|1|1"><forward id="r1"/></quote>看看')
      expect(parseSpy).toHaveBeenCalledTimes(1)
    } finally {
      parseSpy.mockRestore()
    }
  })

  it('enriches message content without duplicating existing elements or ignoring quoted forwards', () => {
    const fwd = h('forward', { id: 'res-1', preview: 'hello' })
    expect(enrichMessageContent('看看这个', [fwd])).toBe('看看这个<forward id="res-1" preview="hello"/>')
    // Already contains a forward element -> unchanged
    expect(enrichMessageContent('看看<forward id="res-1"/>', [fwd])).toBe('看看<forward id="res-1"/>')
    // Forward inside a <quote> does NOT block appending a new top-level <forward>
    expect(enrichMessageContent('<quote id="2|1|1"><forward id="old"/></quote>再转一条', [fwd])).toBe(
      '<quote id="2|1|1"><forward id="old"/></quote>再转一条<forward id="res-1" preview="hello"/>',
    )

    // Empty <quote> filled from cache; non-empty <quote> left untouched
    expect(
      enrichEmptyQuoteElements('<quote id="2|1|1"/>看看', id => (id === '2|1|1' ? [fwd] : undefined)),
    ).toBe('<quote id="2|1|1"><forward id="res-1" preview="hello"/></quote>看看')
    expect(
      enrichEmptyQuoteElements('<quote id="2|1|1">已有内容</quote>看看', () => [fwd]),
    ).toBe('<quote id="2|1|1">已有内容</quote>看看')
  })
})

describe('NTQQEventBridge integrated with BotsService', () => {
  let ctx: Context
  let bot: Bot

  beforeEach(async () => {
    ctx = new Context()
    await ctx.use(BotsService)
    bot = makeNtBot()
    ctx.bots.register(bot)
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
    vi.useRealTimers()
  })

  it('bridges standalone group and direct merged forwards to bot/message and bot/session', async () => {
    const messages: Session[] = []
    const taps: Session[] = []
    ctx.on('bot/message', (session, next) => {
      messages.push(session)
      return next()
    })
    ctx.on('bot/session', (session) => {
      taps.push(session)
    })

    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgId: '74000000001',
        msgTime: 1700000000,
        msgSeq: 157421,
        chatType: 2,
        peerUid: '595858270',
        peerUin: 595858270,
        peerName: '测试群',
        senderUin: 2624664964,
        sendNickName: '佐伯桂',
        sendMemberName: '佐伯 桂',
        elements: [
          {
            elementType: 16,
            multiForwardMsgElement: {
              resId: 'res-group-1',
              fileName: 'MultiMsg',
              xmlContent: SAMPLE_FORWARD_XML.replace('res-xml-001', 'res-group-1'),
            },
          },
        ],
      },
    })

    expect(messages).toHaveLength(1)
    expect(taps).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      type: 'message-created',
      platform: 'ntqq',
      selfId: '3485296518',
      guildId: '595858270',
      channelId: '595858270',
      userId: '2624664964',
      messageId: '2|595858270|157421',
      isDirect: false,
    })
    expect(messages[0].elements).toHaveLength(1)
    expect(messages[0].elements[0].type).toBe('forward')
    expect(messages[0].elements[0].attrs).toMatchObject({
      id: 'res-group-1',
      fileName: 'MultiMsg',
    })
    expect(messages[0].event.member?.nick).toBe('佐伯 桂')
    expect(messages[0].event.user?.name).toBe('佐伯桂')
    expect(messages[0].event.guild?.name).toBe('测试群')

    await messages[0].reply('收到了')
    expect(bot.sendMessage).toHaveBeenCalledWith('595858270', '收到了', {
      quote: '2|595858270|157421',
      referrer: undefined,
    })

    // Direct / C2C standalone merged forward
    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000010,
        msgSeq: 88,
        chatType: 1,
        peerUid: 'u_friend',
        peerUin: 20002,
        peerName: '小雪',
        senderUin: 20002,
        sendNickName: '小雪',
        elements: [
          {
            elementType: 16,
            multiForwardMsgElement: {
              resId: 'res-direct-1',
              title: '私聊记录',
              preview: ['A: 你好'],
              summary: '查看1条消息',
            },
          },
        ],
      },
    })

    expect(messages).toHaveLength(2)
    expect(messages[1]).toMatchObject({
      guildId: undefined,
      channelId: 'private:20002',
      userId: '20002',
      messageId: '1|u_friend|88',
      isDirect: true,
    })
    expect(messages[1].elements[0].attrs).toMatchObject({
      id: 'res-direct-1',
      preview: '私聊记录 | A: 你好 | 查看1条消息',
    })
  })

  it('bridges standalone file and structLongMsg messages', async () => {
    const messages: Session[] = []
    ctx.on('bot/message', (session, next) => {
      messages.push(session)
      return next()
    })

    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000020,
        msgSeq: 201,
        chatType: 2,
        peerUid: '595858270',
        peerUin: 595858270,
        senderUin: 10001,
        sendNickName: '阿明',
        elements: [
          {
            elementType: 3,
            fileElement: {
              fileUuid: 'uuid-doc-1',
              fileName: '企划书.pdf',
              fileSize: 102400,
              fileMd5: 'abcd1234',
            },
          },
        ],
      },
    })

    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000021,
        msgSeq: 202,
        chatType: 2,
        peerUid: '595858270',
        peerUin: 595858270,
        senderUin: 10001,
        sendNickName: '阿明',
        elements: [
          {
            elementType: 13,
            structLongMsgElement: {
              resId: 'res-struct-fwd',
              xmlContent: SAMPLE_FORWARD_XML.replace('res-xml-001', 'res-struct-fwd'),
            },
          },
        ],
      },
    })

    expect(messages).toHaveLength(2)
    expect(messages[0].elements[0]).toMatchObject({
      type: 'file',
      attrs: { id: 'uuid-doc-1', title: '企划书.pdf', size: '102400', md5: 'abcd1234' },
    })
    expect(messages[1].elements[0]).toMatchObject({
      type: 'forward',
      attrs: { id: 'res-struct-fwd', fileName: 'MultiMsg' },
    })
  })

  it('enriches mixed messages dispatched by plugin-nt-protocol and populates empty quotes to forwards', async () => {
    const messages: Session[] = []
    ctx.on('bot/message', (session, next) => {
      messages.push(session)
      return next()
    })

    // Mixed text + multiForwardMsgElement: nt/message-created arrives first, protocol dispatches text-only
    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000030,
        msgSeq: 300,
        chatType: 2,
        peerUid: '595858270',
        peerUin: 595858270,
        senderUin: 10001,
        sendNickName: '阿明',
        elements: [
          { elementType: 1, textElement: { atType: 0, content: '帮我看看这个' } },
          { elementType: 16, multiForwardMsgElement: { resId: 'res-mixed-1', preview: ['条目1'] } },
        ],
      },
    })
    // Not dispatched prematurely as standalone
    expect(messages).toHaveLength(0)

    // Protocol plugin dispatches its decoded text-only NeutralEvent
    await ctx.bots.dispatch(bot, {
      sn: 1,
      type: 'message-created',
      self_id: bot.selfId,
      platform: bot.platform,
      timestamp: Date.now(),
      user: { id: '10001', name: '阿明' },
      guild: { id: '595858270' },
      channel: { id: '595858270', type: Channel.Type.TEXT },
      message: { id: '2|595858270|300', content: '帮我看看这个' },
    })

    expect(messages).toHaveLength(1)
    expect(messages[0].elements.map(el => el.type)).toEqual(['text', 'forward'])
    expect(messages[0].elements[1].attrs).toMatchObject({ id: 'res-mixed-1', preview: '条目1' })

    // Later, another user quotes message 2|595858270|300 and plugin-nt-protocol produces an empty <quote/>
    await ctx.bots.dispatch(bot, {
      sn: 2,
      type: 'message-created',
      self_id: bot.selfId,
      platform: bot.platform,
      timestamp: Date.now(),
      user: { id: '10002', name: '小雪' },
      guild: { id: '595858270' },
      channel: { id: '595858270', type: Channel.Type.TEXT },
      message: { id: '2|595858270|301', content: '<quote id="2|595858270|300"/>总结一下' },
    })

    expect(messages).toHaveLength(2)
    expect(messages[1].elements[0].type).toBe('quote')
    expect(messages[1].elements[0].children).toHaveLength(1)
    expect(messages[1].elements[0].children[0]).toMatchObject({
      type: 'forward',
      attrs: { id: 'res-mixed-1', preview: '条目1' },
    })
  })

  it('deduplicates standalone forwards if a future plugin-nt-protocol also dispatches them', async () => {
    const messages: Session[] = []
    ctx.on('bot/message', (session, next) => {
      messages.push(session)
      return next()
    })

    // Order A: nt/message-created fires first, then protocol dispatches the same msgId multiple times
    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000040,
        msgSeq: 401,
        chatType: 2,
        peerUid: '595858270',
        senderUin: 10001,
        elements: [{ elementType: 16, multiForwardMsgElement: { resId: 'res-dup-1' } }],
      },
    })
    for (let i = 0; i < 2; i++) {
      await ctx.bots.dispatch(bot, {
        sn: 1 + i,
        type: 'message-created',
        self_id: bot.selfId,
        platform: bot.platform,
        timestamp: Date.now(),
        user: { id: '10001' },
        guild: { id: '595858270' },
        channel: { id: '595858270', type: Channel.Type.TEXT },
        message: { id: '2|595858270|401', content: '<forward id="res-dup-1"/>' },
      })
    }
    expect(messages).toHaveLength(1)

    // Order B: protocol dispatches first, then nt/message-created arrives
    await ctx.bots.dispatch(bot, {
      sn: 2,
      type: 'message-created',
      self_id: bot.selfId,
      platform: bot.platform,
      timestamp: Date.now(),
      user: { id: '10001' },
      guild: { id: '595858270' },
      channel: { id: '595858270', type: Channel.Type.TEXT },
      message: { id: '2|595858270|402', content: '<forward id="res-dup-2"/>' },
    })
    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000041,
        msgSeq: 402,
        chatType: 2,
        peerUid: '595858270',
        senderUin: 10001,
        elements: [{ elementType: 16, multiForwardMsgElement: { resId: 'res-dup-2' } }],
      },
    })
    expect(messages).toHaveLength(2)
  })

  it('falls back to dispatching reply+forward when plugin-nt-protocol drops an unresolvable reply', async () => {
    vi.useFakeTimers()
    const messages: Session[] = []
    ctx.on('bot/message', (session, next) => {
      messages.push(session)
      return next()
    })

    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000050,
        msgSeq: 501,
        chatType: 2,
        peerUid: '595858270',
        senderUin: 10001,
        elements: [
          { elementType: 7, replyElement: { replyMsgSeq: 500 } },
          { elementType: 16, multiForwardMsgElement: { resId: 'res-reply-fallback' } },
        ],
      },
    })
    expect(messages).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(600)
    expect(messages).toHaveLength(1)
    expect(messages[0].elements.map(el => el.type)).toEqual(['quote', 'forward'])
    expect(messages[0].elements[0].attrs.id).toBe('2|595858270|500')
    expect(messages[0].elements[1].attrs.id).toBe('res-reply-fallback')

    // C2C reply+forward also emits <quote> and populates cached quoted forward children
    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000051,
        msgSeq: 600,
        chatType: 1,
        peerUid: 'u_friend',
        peerUin: 20002,
        senderUin: 20002,
        elements: [{ elementType: 16, multiForwardMsgElement: { resId: 'res-c2c-quoted' } }],
      },
    })
    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000052,
        msgSeq: 601,
        chatType: 1,
        peerUid: 'u_friend',
        peerUin: 20002,
        senderUin: 20002,
        elements: [
          { elementType: 7, replyElement: { replyMsgSeq: 600 } },
          { elementType: 16, multiForwardMsgElement: { resId: 'res-c2c-reply-fwd' } },
        ],
      },
    })
    await vi.advanceTimersByTimeAsync(600)
    expect(messages).toHaveLength(3)
    expect(messages[2].elements[0].type).toBe('quote')
    expect(messages[2].elements[0].attrs.id).toBe('1|u_friend|600')
    expect(messages[2].elements[0].children[0]).toMatchObject({ type: 'forward', attrs: { id: 'res-c2c-quoted' } })
    expect(messages[2].elements[1]).toMatchObject({ type: 'forward', attrs: { id: 'res-c2c-reply-fwd' } })
  })

  it('cancels pending reply-fallback timers when a bot is unregistered', async () => {
    vi.useFakeTimers()
    const tempCtx = new Context()
    try {
      await tempCtx.use(BotsService)
      const tempBot = makeNtBot('9990001')
      const unregister = tempCtx.bots.register(tempBot)

      const messages: Session[] = []
      tempCtx.on('bot/message', (session, next) => {
        messages.push(session)
        return next()
      })

      await emitNT(tempCtx, 'nt/message-created', {
        message: {
          msgTime: 1700000060,
          msgSeq: 610,
          chatType: 2,
          peerUid: '595858270',
          senderUin: 10001,
          elements: [
            { elementType: 7, replyElement: { replyMsgSeq: 609 } },
            { elementType: 16, multiForwardMsgElement: { resId: 'res-cancelled' } },
          ],
        },
      })
      unregister()
      await vi.advanceTimersByTimeAsync(600)
      expect(messages).toHaveLength(0)
    } finally {
      await tempCtx.fiber.dispose()
    }
  })

  it('populates member roles and falls back to ntUserApi.getUserByUid when nicknames are absent', async () => {
    const getUserByUid = vi.fn(async (uid: string) => ({ nick: uid === 'u_10001' ? 'API昵称' : '好友昵称' }))
    class MockUserApi extends Service {
      getUserByUid = getUserByUid
      constructor(c: Context) {
        super(c, 'ntUserApi')
      }
    }
    await ctx.use(MockUserApi)

    const messages: Session[] = []
    ctx.on('bot/message', (session, next) => {
      messages.push(session)
      return next()
    })

    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000070,
        msgSeq: 701,
        chatType: 2,
        peerUid: '595858270',
        peerUin: 595858270,
        senderUin: 10001,
        senderUid: 'u_10001',
        memberRole: 3,
        elements: [{ elementType: 16, multiForwardMsgElement: { resId: 'res-role-1' } }],
      },
    })
    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000071,
        msgSeq: 702,
        chatType: 1,
        peerUid: 'u_friend',
        peerUin: 20002,
        senderUin: 20002,
        senderUid: 'u_friend',
        elements: [{ elementType: 16, multiForwardMsgElement: { resId: 'res-direct-nick' } }],
      },
    })

    expect(messages).toHaveLength(2)
    expect(messages[0].event.user?.name).toBe('API昵称')
    expect(messages[0].event.member?.roles).toEqual([{ id: '3', name: 'admin' }])
    expect(messages[1].event.user?.name).toBe('好友昵称')
    expect(messages[1].event.channel?.name).toBe('好友昵称')
    // peerUid === senderUid reuses the single resolved nick without a duplicate lookup
    expect(getUserByUid).toHaveBeenCalledTimes(2)
  })

  it('disambiguates multiple NTQQ bots via qqProtocol.selfInfo without throwing', async () => {
    const secondBot = makeNtBot('888888888')
    ctx.bots.register(secondBot)
    class MockProtocol extends Service {
      selfInfo = { uin: '888888888' }
      constructor(c: Context) {
        super(c, 'qqProtocol')
      }
    }
    await ctx.use(MockProtocol)

    const events: Session[] = []
    ctx.on('bot/event', (session) => {
      events.push(session)
    })
    await emitNT(ctx, 'nt/group-disband', { groupCode: 595858270, operatorUin: 10001 })
    expect(events).toHaveLength(1)
    expect(events[0].selfId).toBe('888888888')
  })

  it('bridges group and friend nudges with actor userId and cross-source deduplication', async () => {
    const events: Session[] = []
    ctx.on('bot/event', (session) => {
      events.push(session)
    })

    // Group poke targeting bot
    await emitNT(ctx, 'nt/group-nudge', {
      groupCode: 595858270,
      senderUin: 1872581107,
      senderUid: 'u_sender',
      receiverUin: 3485296518,
      receiverUid: 'u_bot',
      displayAction: '拍了拍',
      displaySuffix: '的小脑袋',
      displayActionImgUrl: 'https://example.com/poke.png',
    })

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'internal',
      platform: 'ntqq',
      selfId: '3485296518',
      guildId: '595858270',
      channelId: '595858270',
      userId: '1872581107',
      isDirect: false,
    })
    expect(events[0].event.operator).toEqual({ id: '1872581107' })
    expect(events[0].event._type).toBe('ntqq/group-nudge')
    expect(events[0].event._data).toMatchObject({
      notice_type: 'notify',
      sub_type: 'poke',
      group_id: '595858270',
      user_id: '1872581107',
      target_id: '3485296518',
      action: '拍了拍',
      suffix: '的小脑袋',
      action_img_url: 'https://example.com/poke.png',
      groupCode: 595858270,
      senderUin: 1872581107,
      receiverUin: 3485296518,
    })

    // Cross-source duplicate poke dispatched externally immediately after is suppressed
    await ctx.bots.dispatch(bot, {
      sn: 10,
      type: 'internal',
      self_id: bot.selfId,
      platform: bot.platform,
      timestamp: Date.now(),
      guild: { id: '595858270' },
      channel: { id: '595858270', type: Channel.Type.TEXT },
      user: { id: '3485296518' },
      operator: { id: '1872581107' },
      _type: 'qq/poke',
      _data: {
        notice_type: 'notify',
        sub_type: 'poke',
        group_id: '595858270',
        user_id: '1872581107',
        target_id: '3485296518',
      },
    })
    expect(events).toHaveLength(1)

    // Genuine second rapid poke via nt/group-nudge IS still delivered
    await emitNT(ctx, 'nt/group-nudge', {
      groupCode: 595858270,
      senderUin: 1872581107,
      receiverUin: 3485296518,
      displayAction: '戳了戳',
      displaySuffix: '',
    })
    expect(events).toHaveLength(2)

    // Private friend poke targeting bot
    await emitNT(ctx, 'nt/friend-nudge', {
      uin: 20002,
      uid: 'u_friend',
      isSelfSend: false,
      isSelfReceive: true,
      displayAction: '戳了戳',
      displaySuffix: '的脸颊',
    })
    expect(events).toHaveLength(3)
    expect(events[2]).toMatchObject({
      type: 'internal',
      channelId: 'private:20002',
      guildId: undefined,
      userId: '20002',
      isDirect: true,
    })
    expect(events[2].event.operator).toEqual({ id: '20002' })
    expect(events[2].event._type).toBe('ntqq/friend-nudge')
    expect(events[2].event._data).toMatchObject({
      sub_type: 'poke',
      user_id: '20002',
      target_id: '3485296518',
      action: '戳了戳',
      suffix: '的脸颊',
    })

    // Private poke initiated by bot -> operator and user are bot, target_id is friend
    await emitNT(ctx, 'nt/friend-nudge', {
      uin: 20002,
      isSelfSend: true,
      isSelfReceive: false,
      displayAction: '戳了戳',
      displaySuffix: '',
    })
    expect(events).toHaveLength(4)
    expect(events[3].event.operator).toEqual({ id: '3485296518' })
    expect(events[3].userId).toBe('3485296518')
    expect(events[3].event._data).toMatchObject({ user_id: '3485296518', target_id: '20002' })
  })

  it('bridges friend-added, friend-deleted, and unbridged group/profile NTQQ notice events', async () => {
    const events: Session[] = []
    ctx.on('bot/event', (session) => {
      events.push(session)
    })

    await emitNT(ctx, 'nt/friend-added', { uin: 20001, uid: 'u_1' })
    await emitNT(ctx, 'nt/friend-removed', { uin: 20001, uid: 'u_1' })
    await emitNT(ctx, 'nt/group-disband', { groupCode: 595858270, operatorUin: 10001 })
    await emitNT(ctx, 'nt/group-admin-changed', {
      groupCode: 595858270,
      targetUin: 10002,
      operatorUin: 10001,
      isSet: true,
    })
    await emitNT(ctx, 'nt/group-mute', { groupCode: 595858270, memberUin: 10002, operatorUin: 10001, duration: 600 })
    await emitNT(ctx, 'nt/group-whole-mute', { groupCode: 595858270, operatorUin: 10001, isMute: true })
    await emitNT(ctx, 'nt/group-essence-message-changed', {
      groupCode: 595858270,
      msgSeq: 777,
      senderUin: 10002,
      operatorUin: 10001,
      isSet: true,
    })
    await emitNT(ctx, 'nt/group-member-card-name-changed', {
      groupCode: 595858270,
      uin: 10002,
      oldCardName: '旧名片',
      newCardName: '新名片',
    })
    await emitNT(ctx, 'nt/group-member-special-title-changed', {
      groupCode: 595858270,
      uin: 10002,
      newSpecialTitle: '龙王',
    })
    await emitNT(ctx, 'nt/profile-like', { uin: 10003, nick: '点赞侠', times: 10 })
    await emitNT(ctx, 'nt/pin-changed', { chatType: 2, peerUid: '595858270', peerUin: 595858270, isPinned: true })

    expect(events.map(e => (e.type === 'internal' ? e.event._type : e.type))).toEqual([
      'friend-added',
      'friend-deleted',
      'ntqq/group-disband',
      'ntqq/group-admin-changed',
      'ntqq/group-mute',
      'ntqq/group-whole-mute',
      'ntqq/group-essence-message-changed',
      'ntqq/group-member-card-name-changed',
      'ntqq/group-member-special-title-changed',
      'ntqq/profile-like',
      'ntqq/pin-changed',
    ])

    expect(events[0]).toMatchObject({
      type: 'friend-added',
      userId: '20001',
      channelId: 'private:20001',
      isDirect: true,
    })
    expect(events[1]).toMatchObject({
      type: 'friend-deleted',
      userId: '20001',
      channelId: 'private:20001',
      isDirect: true,
    })
    expect(events[3].event.member?.roles).toEqual([{ id: '3', name: 'admin' }])
    expect(events[6].messageId).toBe('2|595858270|777')
    expect(events[7].event.member?.nick).toBe('新名片')
    expect(events[9].event.user).toEqual({ id: '10003', name: '点赞侠' })
  })

  it('respects guild and user scope policies on nudges and routes bot self-forwards to bot/event', async () => {
    const owners = new WeakMap<object, string>()
    const scopes: Record<string, (place: Place) => boolean> = {}
    ctx.bots.usePolicy({
      owner: c => owners.get(c.fiber),
      accepts: (owner, place) => scopes[owner]?.(place) ?? true,
      rank: () => undefined,
      failed: () => {},
    })

    const received: string[] = []
    const fiber = ctx.use({
      apply(pluginCtx: Context) {
        pluginCtx.on('bot/message', (session) => {
          received.push(`msg:${session.guildId}:${session.userId}`)
        })
        pluginCtx.on('bot/event', (session) => {
          received.push(`evt:${session.type}:${session.guildId ?? 'dm'}:${session.userId}`)
        })
      },
    })
    await fiber
    owners.set(fiber.ctx.fiber, 'scoped-plugin')
    scopes['scoped-plugin'] = place =>
      (place.guildId === undefined || place.guildId === '111')
      && (place.userId === '1872581107' || place.userId === '3485296518')

    // Wrong guild -> blocked
    await emitNT(ctx, 'nt/group-nudge', { groupCode: 222, senderUin: 1872581107, receiverUin: 3485296518 })
    // Allowed guild but blocked user (poker) -> blocked even though receiver is bot
    await emitNT(ctx, 'nt/group-nudge', { groupCode: 111, senderUin: 999999, receiverUin: 3485296518 })
    // Allowed guild and allowed poker -> passes
    await emitNT(ctx, 'nt/group-nudge', { groupCode: 111, senderUin: 1872581107, receiverUin: 3485296518 })
    // Blocked friend poker -> blocked; allowed friend poker -> passes
    await emitNT(ctx, 'nt/friend-nudge', { uin: 999999, isSelfSend: false, isSelfReceive: true })
    await emitNT(ctx, 'nt/friend-nudge', { uin: 1872581107, isSelfSend: false, isSelfReceive: true })
    // Self-sent forward routes to bot/event, not bot/message
    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgSeq: 1,
        chatType: 2,
        peerUid: '111',
        senderUin: 3485296518,
        elements: [{ elementType: 16, multiForwardMsgElement: { resId: 'self-fwd' } }],
      },
    })

    expect(received).toEqual([
      'evt:internal:111:1872581107',
      'evt:internal:dm:1872581107',
      'evt:message-created:111:3485296518',
    ])
  })

  it('forwards bridged forwards, ntqq:xml, and nudges cleanly through SatoriAdapter', async () => {
    await ctx.use(SatoriAdapter, { enable: true, host: '127.0.0.1', port: 0, token: '' })
    const dispatched: Record<string, any>[] = []
    const satori = ctx.satori as unknown as { server: { dispatch: (body: unknown) => void } }
    vi.spyOn(satori.server, 'dispatch').mockImplementation((body) => {
      dispatched.push(body as Record<string, any>)
    })

    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000100,
        msgSeq: 900,
        chatType: 2,
        peerUid: '595858270',
        senderUin: 10001,
        sendNickName: '阿明',
        elements: [{ elementType: 16, multiForwardMsgElement: { resId: 'res-satori-1', preview: ['预览'] } }],
      },
    })
    await emitNT(ctx, 'nt/message-created', {
      message: {
        msgTime: 1700000101,
        msgSeq: 901,
        chatType: 2,
        peerUid: '595858270',
        senderUin: 10001,
        elements: [
          {
            elementType: 13,
            structLongMsgElement: { resId: 'xml-1', xmlContent: '<msg><title>卡片</title></msg>' },
          },
        ],
      },
    })
    await emitNT(ctx, 'nt/group-nudge', {
      groupCode: 595858270,
      senderUin: 10001,
      receiverUin: 3485296518,
      displayAction: '戳了戳',
      displaySuffix: '',
    })

    expect(dispatched).toHaveLength(3)
    expect(dispatched[0]).toMatchObject({
      type: 'message-created',
      platform: 'ntqq',
      message: { id: '2|595858270|900', content: '<forward id="res-satori-1" preview="预览"/>' },
    })
    // Satori wire renames <ntqq:xml> to <luckylillia-ntqq:xml>
    expect(dispatched[1].message.content).toContain('<luckylillia-ntqq:xml ')
    expect(dispatched[2]).toMatchObject({
      type: 'internal',
      platform: 'ntqq',
      _type: 'ntqq/group-nudge',
      guild: { id: '595858270' },
      operator: { id: '10001' },
      user: { id: '10001' },
    })
    expect(dispatched[2]._data).toMatchObject({ sub_type: 'poke', user_id: '10001', target_id: '3485296518' })
  })

  it('remains inert when no NTQQ bot is registered', async () => {
    const otherCtx = new Context()
    try {
      await otherCtx.use(BotsService)
      const qqBot: Bot = {
        platform: 'qq',
        selfId: 'APPID',
        sid: 'qq:APPID',
        status: 1,
        features: [],
        sendMessage: async () => [],
      }
      otherCtx.bots.register(qqBot)

      const seen: NeutralEvent[] = []
      otherCtx.on('bot/session', (session) => {
        seen.push(session.event)
      })
      await emitNT(otherCtx, 'nt/group-nudge', { groupCode: 123, senderUin: 1, receiverUin: 2 })
      await emitNT(otherCtx, 'nt/message-created', {
        message: {
          msgSeq: 1,
          chatType: 2,
          peerUid: '123',
          senderUin: 1,
          elements: [{ elementType: 16, multiForwardMsgElement: { resId: 'r1' } }],
        },
      })
      expect(seen).toHaveLength(0)
    } finally {
      await otherCtx.fiber.dispose()
    }
  })
})
