import { describe, expect, it, vi } from 'vitest'
import type { Context } from 'cordis'
import { registerDispatcher } from '@/ntqqapi/dispatcher'
import { Msg } from '@/ntqqapi/proto'

const MSG_PUSH = 'trpc.msg.olpush.OlPushService.MsgPush'

function setup() {
  let onRaw: ((data: { cmd: string; payload: Buffer }) => void) | undefined
  const ctx = {
    on: vi.fn((name: string, listener: typeof onRaw) => {
      if (name === 'qq/raw') onRaw = listener
    }),
    parallel: vi.fn(),
    logger: { warn: vi.fn() },
    store: {
      addUix: vi.fn(async () => {}),
      getGroupMemberCardName: vi.fn(async () => undefined),
      setGroupMemberCardName: vi.fn(async () => {}),
    },
  }
  registerDispatcher(ctx as unknown as Context)
  const push = (message: Parameters<typeof Msg.Message.encode>[0]) => {
    onRaw!({ cmd: MSG_PUSH, payload: Buffer.from(Msg.PushMsg.encode({ message: Msg.Message.encode(message) })) })
  }
  return { ctx, push }
}

describe('group message pushes', () => {
  it('skips one without its group, logging it whole instead of throwing', () => {
    const { ctx, push } = setup()
    push({ routingHead: { fromUin: 12345, fromUid: 'u_sender' }, contentHead: { msgType: 82, subType: 0, random: 1, msgTime: 1 } })
    expect(ctx.logger.warn).toHaveBeenCalledTimes(1)
    expect(ctx.logger.warn.mock.calls[0][0]).toMatch(/^skipped a group message push without its group: subType=0 fromUin=12345 hex=[0-9a-f]+$/)
    expect(ctx.store.addUix).not.toHaveBeenCalled()
    expect(ctx.parallel).not.toHaveBeenCalled()
  })

  it('still delivers one with its group', () => {
    const { ctx, push } = setup()
    push({
      routingHead: { fromUin: 12345, fromUid: 'u_sender', group: { groupCode: 284840486, groupCard: 'card', groupCardType: 1 } },
      contentHead: { msgType: 82, subType: 0, random: 1, msgTime: 1, groupMsgSeqOrC2cClientSeq: 7 },
    })
    expect(ctx.logger.warn).not.toHaveBeenCalled()
    expect(ctx.parallel).toHaveBeenCalledWith('nt/message-created', {
      message: expect.objectContaining({ peerUin: 284840486, senderUin: 12345, sendMemberName: 'card' }),
    })
  })
})
