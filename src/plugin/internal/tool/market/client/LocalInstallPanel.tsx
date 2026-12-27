import React, { useId, useRef, useState } from 'react'
import { CheckCircle2, FileArchive, Loader2, ShieldAlert, Upload, X, XCircle } from 'lucide-react'
import { usePluginContext, type PluginPackageProgress } from '@luckylillia-dev/plugin-sdk/webui'

export interface LocalInstalledSummary {
  name: string
  title?: string
  version?: string
  updated?: boolean
  entries?: string[]
}

export interface LocalFileInstallResult {
  ok: boolean
  installed?: LocalInstalledSummary
  error?: string
}

interface QueuedFile {
  key: string
  file: File
  status: 'pending' | 'installing' | 'done' | 'error'
  error?: string
  summary?: string
}

interface Props {
  busy: boolean
  disabled: boolean
  progress?: PluginPackageProgress
  error?: string
  onRetry(): void
  onInstallFile(file: File): Promise<LocalFileInstallResult>
  onBatchComplete(installed: LocalInstalledSummary[], hadFailures: boolean): void
}

const fileKey = (file: File) => `${file.name}::${file.size}::${file.lastModified}`
const formatSize = (size: number) => size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KiB` : `${(size / 1024 / 1024).toFixed(2)} MiB`

/** Upload controls inside the host's local installation dialog; supports single and multi-file batch installs. */
const LocalInstallPanel: React.FC<Props> = ({
  busy,
  disabled,
  progress,
  error,
  onRetry,
  onInstallFile,
  onBatchComplete,
}) => {
  const ctx = usePluginContext()
  const input = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const [queue, setQueue] = useState<QueuedFile[]>([])
  const [confirmed, setConfirmed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [batchCursor, setBatchCursor] = useState<{ index: number; total: number; name: string } | null>(null)
  const [panelError, setPanelError] = useState('')
  const confirmation = useId()
  const working = busy || submitting
  const blocked = disabled || working

  const pendingCount = queue.filter(item => item.status !== 'done').length

  // Only block file selection while an install is actively running: background list refreshes
  // (e.g. returning from Android's document picker) must never silently discard chosen files.
  const select = (fileList: FileList | null) => {
    if (working || !fileList?.length) return
    const valid: File[] = []
    const rejected: string[] = []
    for (const selected of Array.from(fileList)) {
      if (!/[.](zip|tgz|tar[.]gz)$/i.test(selected.name)) {
        rejected.push(`${selected.name || '未知文件'}（仅支持 .zip / .tgz / .tar.gz）`)
      } else if (!selected.size) {
        rejected.push(`${selected.name}（文件为空或读取失败）`)
      } else {
        valid.push(selected)
      }
    }

    if (rejected.length) {
      const msg = valid.length
        ? `已跳过 ${rejected.length} 个无效文件：${rejected.join('；')}`
        : `请选择有效的 .zip / .tgz / .tar.gz 插件包：${rejected.join('；')}`
      setPanelError(msg)
      ctx.toast(msg, 'error')
    } else {
      setPanelError('')
    }

    if (!valid.length) return

    setQueue(prev => {
      // Drop already-finished items from an earlier partial batch before adding new files.
      const base = prev.filter(item => item.status !== 'done')
      const seen = new Set(base.map(item => item.key))
      const added: QueuedFile[] = []
      for (const file of valid) {
        const key = fileKey(file)
        if (seen.has(key)) continue
        seen.add(key)
        added.push({ key, file, status: 'pending' })
      }
      return added.length ? [...base, ...added] : base
    })
    setConfirmed(false)
  }

  const removeFile = (key: string) => {
    if (working) return
    setQueue(prev => prev.filter(item => item.key !== key))
    setPanelError('')
  }

  const clearQueue = () => {
    if (working) return
    setQueue([])
    setConfirmed(false)
    setPanelError('')
  }

  const install = async () => {
    const targets = queue.filter(item => item.status !== 'done')
    if (!targets.length || !confirmed || blocked) return
    setPanelError('')
    setSubmitting(true)
    const installed: LocalInstalledSummary[] = []
    let failures = 0
    try {
      for (let i = 0; i < targets.length; i++) {
        const current = targets[i]
        setBatchCursor({ index: i + 1, total: targets.length, name: current.file.name })
        setQueue(prev => prev.map(item => item.key === current.key
          ? { ...item, status: 'installing', error: undefined }
          : item))

        const result = await onInstallFile(current.file)
        if (result.ok) {
          if (result.installed) installed.push(result.installed)
          const label = result.installed
            ? `${result.installed.title || result.installed.name}${result.installed.version ? ` v${result.installed.version}` : ''}`
            : current.file.name
          setQueue(prev => prev.map(item => item.key === current.key
            ? { ...item, status: 'done', error: undefined, summary: result.installed?.updated ? `已更新 ${label}` : `已安装 ${label}` }
            : item))
        } else {
          failures++
          setQueue(prev => prev.map(item => item.key === current.key
            ? { ...item, status: 'error', error: result.error || '安装失败' }
            : item))
        }
      }

      if (failures === 0) {
        setQueue([])
        setConfirmed(false)
      } else {
        setPanelError(installed.length
          ? `已安装 ${installed.length} 个插件，${failures} 个安装失败（保留在下方，可移除或重试）`
          : `${failures} 个插件安装失败，请查看下方错误信息`)
      }
      onBatchComplete(installed, failures > 0)
    } finally {
      setBatchCursor(null)
      setSubmitting(false)
    }
  }

  const activeTotal = batchCursor?.total ?? 0
  const buttonLabel = working
    ? (batchCursor && activeTotal > 1
      ? `正在安装 ${batchCursor.index}/${activeTotal}${progress?.percent !== undefined ? ` (${progress.percent}%)` : '…'}`
      : (progress?.percent !== undefined ? `正在安装 ${progress.percent}%` : '正在安装…'))
    : pendingCount > 1
      ? `安装 ${pendingCount} 个插件`
      : '安装插件'

  return (
    <div className="space-y-4">
      <input
        ref={input}
        type="file"
        multiple
        accept=".zip,.tgz,.tar.gz"
        aria-label="选择本地插件压缩包"
        className="hidden"
        disabled={working}
        onChange={event => {
          select(event.currentTarget.files)
          // Selecting the same file again must work after canceling or a failed install.
          event.currentTarget.value = ''
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={working}
        onDragEnter={event => {
          event.preventDefault()
          if (working || !event.dataTransfer.types.includes('Files')) return
          dragDepth.current++
          setDragging(true)
        }}
        onDragOver={event => {
          event.preventDefault()
          event.dataTransfer.dropEffect = working ? 'none' : 'copy'
        }}
        onDragLeave={event => {
          event.preventDefault()
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (!dragDepth.current) setDragging(false)
        }}
        onDrop={event => {
          event.preventDefault()
          dragDepth.current = 0
          setDragging(false)
          select(event.dataTransfer.files)
        }}
        className={`w-full rounded-2xl border border-dashed p-5 sm:p-7 text-center transition-colors disabled:opacity-50 ${dragging ? 'border-pink-400 bg-pink-500/10' : 'border-theme-divider bg-theme-item hover:bg-theme-item-hover'}`}
      >
        <Upload size={24} className="mx-auto mb-3 text-pink-500 pointer-events-none" />
        <span className="block text-sm font-medium text-theme pointer-events-none">
          {dragging
            ? '松开以添加插件包'
            : queue.length
              ? '点击继续添加，或拖入更多插件包'
              : '选择插件包（支持多选），或拖到这里'}
        </span>
        <span className="block mt-1.5 text-xs text-theme-muted pointer-events-none">支持 .zip、.tgz、.tar.gz，可一次选择多个批量安装</span>
      </button>

      {panelError && (
        <div role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-xs sm:text-sm text-red-500 break-words [overflow-wrap:anywhere]">
          {panelError}
        </div>
      )}

      {error && (
        <div role="alert" className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm text-red-500">
          <span className="flex-1 min-w-0 break-words [overflow-wrap:anywhere]">加载已安装插件失败：{error}</span>
          <button type="button" onClick={onRetry} disabled={working} className="btn-glass text-theme self-end sm:self-auto whitespace-nowrap shrink-0">重试</button>
        </div>
      )}

      {queue.length > 0 ? (
        <>
          <div className="space-y-2">
            {queue.length > 1 && (
              <div className="flex items-center justify-between text-xs text-theme-muted px-0.5">
                <span>已选 {queue.length} 个插件包{pendingCount < queue.length ? `（待安装 ${pendingCount} 个）` : ''}</span>
                <button
                  type="button"
                  onClick={clearQueue}
                  disabled={working}
                  className="text-theme-secondary hover:text-theme disabled:opacity-40"
                >
                  清空列表
                </button>
              </div>
            )}
            <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
              {queue.map(item => (
                <div key={item.key} className="rounded-xl bg-theme-item p-3 flex items-start gap-3 text-sm">
                  {item.status === 'installing' ? (
                    <Loader2 size={18} className="shrink-0 mt-0.5 animate-spin text-pink-500" />
                  ) : item.status === 'done' ? (
                    <CheckCircle2 size={18} className="shrink-0 mt-0.5 text-emerald-500" />
                  ) : item.status === 'error' ? (
                    <XCircle size={18} className="shrink-0 mt-0.5 text-red-500" />
                  ) : (
                    <FileArchive size={18} className="shrink-0 mt-0.5 text-theme-muted" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="break-all text-theme">{item.file.name}</div>
                    <div className="text-xs text-theme-muted mt-0.5">
                      {formatSize(item.file.size)}
                      {item.status === 'done' && item.summary ? ` · ${item.summary}` : ''}
                    </div>
                    {item.status === 'error' && item.error && (
                      <div className="text-xs text-red-500 mt-1 break-words [overflow-wrap:anywhere]">{item.error}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => removeFile(item.key)}
                    disabled={working}
                    title="移除文件"
                    aria-label={`移除 ${item.file.name}`}
                    className="shrink-0 rounded-lg p-1.5 text-theme-muted hover:text-theme hover:bg-theme-item-hover disabled:opacity-40"
                  >
                    <X size={16} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-start gap-2 text-sm text-theme-secondary">
            <ShieldAlert size={18} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div className="space-y-2 min-w-0">
              <p>请只安装可信来源的文件。插件拥有与 Bot 相同的权限，可读写文件、访问网络和账号信息。</p>
              <p>同名插件会被覆盖；已启用的插件会尝试重新加载新代码。</p>
            </div>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <label htmlFor={confirmation} className="flex items-center gap-2 text-sm text-theme-secondary min-w-0">
              <input id={confirmation} type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={blocked || pendingCount === 0} className="accent-pink-500 shrink-0" />
              <span className="min-w-0">{pendingCount > 1 ? '我信任这些插件并了解以上操作' : '我信任此插件并了解以上操作'}</span>
            </label>
            <button type="button" onClick={() => { void install() }} disabled={blocked || !confirmed || pendingCount === 0} className="btn-primary self-end sm:self-auto sm:ml-auto inline-flex items-center gap-1.5 text-sm whitespace-nowrap shrink-0">
              {working ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
              {buttonLabel}
            </button>
          </div>
          {working && (progress || batchCursor) && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between gap-2 text-xs text-theme-secondary">
                <span className="truncate">
                  {batchCursor && activeTotal > 1 ? `[${batchCursor.index}/${activeTotal}] ${batchCursor.name} · ` : ''}
                  {progress?.detail ?? '正在准备…'}
                </span>
                {progress?.percent !== undefined && <span className="shrink-0 font-mono text-pink-600 dark:text-pink-400">{progress.percent}%</span>}
              </div>
              <div className="h-1.5 w-full rounded-full bg-theme-item overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-200 ${progress?.percent !== undefined ? 'bg-gradient-to-r from-pink-500 to-rose-400' : 'w-1/3 bg-pink-500/60 animate-pulse'}`}
                  style={progress?.percent !== undefined ? { width: `${Math.max(4, Math.min(100, progress.percent))}%` } : undefined}
                />
              </div>
            </div>
          )}
        </>
      ) : <p className="text-xs text-theme-muted">ZIP 顶层需有 package.json；.tgz / .tar.gz 可使用 npm pack 打包。新装插件会在安装后提示确认启用。</p>}
    </div>
  )
}

export default LocalInstallPanel
