import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@luckylillia-dev/plugin-sdk/webui', () => ({
  usePluginContext: () => ({ toast: vi.fn() }),
}))

import LocalInstallPanel from '@/plugin/internal/tool/market/client/LocalInstallPanel'

describe('LocalInstallPanel file selection availability and batch mode', () => {
  it('enables multi-file selection and keeps the file input active during background refreshes', () => {
    const html = renderToStaticMarkup(createElement(LocalInstallPanel, {
      busy: false,
      disabled: true,
      onRetry: () => {},
      onInstallFile: async () => ({ ok: true }),
      onBatchComplete: () => {},
    }))
    expect(html).toContain('type="file"')
    expect(html).toMatch(/<input[^>]*type="file"[^>]*multiple/)
    expect(html).not.toMatch(/<input[^>]*type="file"[^>]*disabled/)
  })

  it('disables the file input while an installation is actively running (busy=true)', () => {
    const html = renderToStaticMarkup(createElement(LocalInstallPanel, {
      busy: true,
      disabled: false,
      onRetry: () => {},
      onInstallFile: async () => ({ ok: true }),
      onBatchComplete: () => {},
    }))
    expect(html).toMatch(/<input[^>]*type="file"[^>]*disabled/)
  })
})
