import { useCallback, useEffect, useRef, useState } from 'react'
import { useBlocker, useNavigate, useParams } from 'react-router'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { Markdown } from 'tiptap-markdown'
import { readDocumentText } from '@/lib/readDocumentText'
import { ArrowLeft, Eye, Share2 } from 'lucide-react'
import { db, type Doc } from '@/db/db'
import { useAnnotations } from '@/db/hooks'
import { getPosition, repairHtmlKind, saveDocSettings, saveMarkdownDoc } from '@/db/docs'
import { DEFAULT_SETTINGS } from './reader/useReadingPosition'
import { shareMarkdown } from '@/lib/shareDoc'
import { useDocumentPrintTitle } from '@/lib/printDocument'
import { useUi } from '@/stores/ui'
import { Button } from '@/shared/ui/Button'
import { fileToDataUrl } from '@/lib/image'
import { cn } from '@/lib/cn'
import { guardNavigation, registerUnsavedGuard } from '@/lib/unsavedGuard'
import { EditorFindExtension } from './editor/editorFind'
import { ReaderHighlights } from './editor/readerHighlights'
import { OrderedListEditing } from './editor/orderedListEditing'
import { EditorFindReplaceBar } from './editor/EditorFindReplaceBar'
import { EditorFocusExtension } from './editor/editorFocus'
import { MdEditorBubbleMenu, MdEditorToolbar, MdLeaveConfirmDialog } from './editor/MdEditorChrome'
import { MdOutlinePanel } from './editor/MdOutlinePanel'
import { InlineMath, MathBlock, MermaidCodeBlock } from './editor/mdMath'
import { MD_TABLE_EXTENSIONS, isCursorInTable } from './editor/mdTable'
import { SlashCommandMenu, detectSlashTrigger, type SlashTriggerState } from './editor/SlashCommandMenu'
import { executeSlashCommand, scrollEditorToHeading } from './editor/typoraCommands'
import { useEditorFindReplace } from './editor/useEditorFindReplace'
import { HighlightMark } from './mdHighlight'
import { CjkEmphasisExtension } from './cjkEmphasis'
import { MarkdownWordCount } from './MarkdownWordCount'
import { clearMdDraft, mdDraftKey, readMdDraft, writeMdDraft, type MdDraft } from './mdDraft'

function formatDraftTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** 检测 TipTap 富文本模式无法无损往返的 Markdown/内联 HTML 语法 */
export function hasTipTapLossySyntax(md: string): boolean {
  // 去掉围栏代码块，避免把代码示例里的 HTML/脚注误判为正文语法
  const stripped = md.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, '')
  if (/<(?:details|summary|sub|sup|u|kbd|iframe|div|span|table|style|font|figure|figcaption)\b/i.test(stripped)) return true
  if (/<!--[\s\S]*?-->/.test(stripped)) return true
  if (/\[\^[^\]]+\]/.test(stripped)) return true
  if (/(?:^|\n)\[[^\]]+\]:\s+\S/.test(stripped)) return true
  return false
}

/** MD 编辑器（M2.5 · TipTap）：新建 / 编辑 Markdown 文档，保存为本地文档 */
export function MdEditorPage() {
  const { docId } = useParams()
  const navigate = useNavigate()
  const toast = useUi((s) => s.toast)
  const [existing, setExisting] = useState<Doc | null>(null)
  const readerAnnotations = useAnnotations(existing?.hash)
  const [title, setTitle] = useState('')
  useDocumentPrintTitle(title || existing?.title)
  const [ready, setReady] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [contentSeed, setContentSeed] = useState<string | null>(null)
  const [countMarkdown, setCountMarkdown] = useState('')
  const [draftCandidate, setDraftCandidate] = useState<MdDraft | null>(null)
  const [moreTools, setMoreTools] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [sourceMode, setSourceMode] = useState(false)
  const [lossyNotice, setLossyNotice] = useState(false)
  const [sourceText, setSourceText] = useState('')
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [focusMode, setFocusMode] = useState(false)
  const [typewriterMode, setTypewriterMode] = useState(false)
  const [editorWidthPct, setEditorWidthPct] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('ws-md-editor-width'))
      return Number.isFinite(saved) && saved >= 50 && saved <= 100 ? saved : DEFAULT_SETTINGS.widthPct
    } catch {
      return DEFAULT_SETTINGS.widthPct
    }
  })
  const [slashTrigger, setSlashTrigger] = useState<SlashTriggerState | null>(null)
  const [docTick, setDocTick] = useState(0)

  const draftKey = mdDraftKey(docId)
  const seedingRef = useRef(false)
  const dirtyRef = useRef(false)
  const savingRef = useRef(false)
  const sourceModeRef = useRef(false)
  sourceModeRef.current = sourceMode
  const sourceTextRef = useRef('')
  sourceTextRef.current = sourceText
  const titleRef = useRef(title)
  titleRef.current = title
  const baseHashRef = useRef(existing?.hash)
  baseHashRef.current = existing?.hash
  const editSeqRef = useRef(0)
  const loadedDocIdRef = useRef<string | null>(null)
  const pendingLeaveRef = useRef<{ proceed: () => void; reset?: () => void } | null>(null)
  const saveRef = useRef<((opts?: { silent?: boolean; navigateOnCreate?: boolean }) => Promise<boolean>) | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const editorPageRef = useRef<HTMLDivElement>(null)
  const bodyScrollRef = useRef<HTMLDivElement>(null)
  const sourceTextareaRef = useRef<HTMLTextAreaElement>(null)
  const insertImagesRef = useRef<(files: File[]) => void>(() => {})
  const countTimerRef = useRef<number | null>(null)

  const clearCountTimer = useCallback(() => {
    if (countTimerRef.current !== null) {
      window.clearTimeout(countTimerRef.current)
      countTimerRef.current = null
    }
  }, [])

  useEffect(() => () => clearCountTimer(), [clearCountTimer])

  useEffect(() => {
    const viewport = window.visualViewport
    const page = editorPageRef.current
    if (!page || !viewport) return
    const resize = () => page.style.setProperty('--editor-viewport-height', `${viewport.height}px`)
    resize()
    viewport.addEventListener('resize', resize)
    return () => viewport.removeEventListener('resize', resize)
  }, [])

  // 载入待编辑文档 + 检测本地未保存草稿
  useEffect(() => {
    let cancelled = false
    setDraftCandidate(null)
    setSaveFailed(false)
    setLossyNotice(false)
    if (!docId) {
      loadedDocIdRef.current = null
      setExisting(null)
      setTitle('无标题文档')
      setContentSeed('')
      setCountMarkdown('')
      sourceModeRef.current = false
      setSourceMode(false)
      dirtyRef.current = false
      setDirty(false)
      editSeqRef.current = 0
      const draft = readMdDraft(mdDraftKey(undefined))
      if (draft && (draft.markdown.trim() || (draft.title.trim() && draft.title !== '无标题文档'))) {
        setDraftCandidate(draft)
      }
      setReady(true)
      return () => { cancelled = true }
    }
    if (loadedDocIdRef.current === docId) {
      return () => { cancelled = true }
    }
    setReady(false)
    void (async () => {
      const doc = await db.docs.get(docId)
      if (cancelled) return
      if (doc?.kind === 'html' && !doc.deletedAt) {
        navigate(`/docs/${doc.id}`, { replace: true })
        return
      }
      if (!doc || doc.deletedAt || doc.kind !== 'md') {
        toast('文档不存在或不是 Markdown')
        navigate('/docs')
        return
      }
      const blob = await db.blobs.get(doc.hash)
      if (blob && await repairHtmlKind(doc, blob.blob)) {
        if (!cancelled) navigate(`/docs/${doc.id}`, { replace: true })
        return
      }
      const [md, pos] = await Promise.all([
        blob ? readDocumentText(blob.blob) : Promise.resolve(''),
        getPosition(doc.hash),
      ])
      if (cancelled) return
      const lossy = hasTipTapLossySyntax(md)
      loadedDocIdRef.current = doc.id
      setExisting(doc)
      if (pos?.settings?.widthPct) setEditorWidthPct(pos.settings.widthPct)
      setTitle(doc.title)
      sourceModeRef.current = lossy
      setSourceMode(lossy)
      setLossyNotice(lossy)
      sourceTextRef.current = md
      setSourceText(md)
      setContentSeed(md)
      setCountMarkdown(md)
      dirtyRef.current = false
      setDirty(false)
      editSeqRef.current = 0
      const draft = readMdDraft(mdDraftKey(docId))
      if (draft) {
        if (draft.markdown !== md || draft.title !== doc.title) {
          setDraftCandidate(draft)
        } else {
          clearMdDraft(mdDraftKey(docId))
        }
      }
      setReady(true)
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId])

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      MermaidCodeBlock,
      TaskList,
      TaskItem.configure({ nested: true }),
      ...MD_TABLE_EXTENSIONS,
      InlineMath,
      MathBlock,
      EditorFindExtension,
      ReaderHighlights,
      OrderedListEditing,
      EditorFocusExtension.configure({ scrollRef: bodyScrollRef }),
      // 图片走 data URL 存进正文：本地优先、导出/同步都自带，不依赖图床
      Image.configure({ inline: false, allowBase64: true }),
      HighlightMark,
      CjkEmphasisExtension,
      Markdown.configure({
        html: false,
        breaks: true,
        transformPastedText: true,
        transformCopiedText: true,
      }),
    ],
    content: '',
    onUpdate: ({ editor }) => {
      setDocTick((t) => t + 1)
      setSlashTrigger(detectSlashTrigger(editor))
      if (!seedingRef.current) {
        editSeqRef.current += 1
        dirtyRef.current = true
        setDirty(true)
        // 防抖序列化字数与大纲 Markdown，避免大文档每次按键同步整篇序列化
        clearCountTimer()
        countTimerRef.current = window.setTimeout(() => {
          countTimerRef.current = null
          if (!editor.isDestroyed && !sourceModeRef.current) {
            setCountMarkdown((editor.storage as { markdown?: { getMarkdown: () => string } }).markdown?.getMarkdown() ?? '')
          }
        }, 300)
      }
    },
    onSelectionUpdate: ({ editor }) => {
      setSlashTrigger(detectSlashTrigger(editor))
    },
    editorProps: {
      attributes: {
        class: 'md-body outline-none min-h-full pb-24',
        spellcheck: 'false',
      },
      // 粘贴 / 拖入图片：转 data URL 后插进正文
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
        if (!files.length) return false
        event.preventDefault()
        insertImagesRef.current(files)
        return true
      },
      handleDrop: (_view, event) => {
        const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'))
        if (!files.length) return false
        event.preventDefault()
        insertImagesRef.current(files)
        return true
      },
    },
  })

  const marks = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor?.isActive('bold') ?? false,
      italic: editor?.isActive('italic') ?? false,
      strike: editor?.isActive('strike') ?? false,
      highlight: editor?.isActive('hl') ?? false,
      heading: editor?.isActive('heading') ? String(editor.getAttributes('heading').level) : 'paragraph',
      bulletList: editor?.isActive('bulletList') ?? false,
      orderedList: editor?.isActive('orderedList') ?? false,
      taskList: editor?.isActive('taskList') ?? false,
      blockquote: editor?.isActive('blockquote') ?? false,
      codeBlock: editor?.isActive('codeBlock') ?? false,
      inTable: editor ? isCursorInTable(editor.state) : false,
    }),
  })

  // 内容就绪后一次性灌入（避免编辑器重建；若已自动切源码模式，则跳过 TipTap 序列化避免无谓解析）
  useEffect(() => {
    if (ready && editor && contentSeed != null) {
      if (!sourceModeRef.current) {
        seedingRef.current = true
        editor.commands.setContent(contentSeed)
        seedingRef.current = false
      }
      sourceTextRef.current = contentSeed
      setSourceText(contentSeed)
      dirtyRef.current = false
      setDirty(false)
    }
  }, [ready, editor, contentSeed])

  useEffect(() => {
    if (!editor || editor.isDestroyed || sourceMode) return
    editor.commands.setReaderHighlights(readerAnnotations)
  }, [editor, ready, contentSeed, readerAnnotations, sourceMode])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.commands.setTyporaModes({ focusMode, typewriterMode })
  }, [editor, focusMode, typewriterMode])

  // Ctrl/Cmd+S 保存
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void saveRef.current?.() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const insertImages = useCallback(
    async (files: File[]) => {
      if (!editor) return
      for (const file of files) {
        if (!file.type.startsWith('image/')) continue
        try {
          const src = await fileToDataUrl(file)
          editor.chain().focus().insertContent([
            { type: 'image', attrs: { src, alt: file.name.replace(/\.[^.]+$/, '') } },
            { type: 'paragraph' },
          ]).run()
        } catch {
          toast('图片插入失败')
        }
      }
    },
    [editor, toast],
  )
  insertImagesRef.current = (files) => void insertImages(files)

  const getLiveMarkdown = useCallback(() => {
    if (sourceModeRef.current) return sourceTextRef.current
    return (editor?.storage as { markdown?: { getMarkdown: () => string } } | undefined)?.markdown?.getMarkdown() ?? ''
  }, [editor])

  const handleSourceChange = useCallback((next: string) => {
    editSeqRef.current += 1
    dirtyRef.current = true
    setDirty(true)
    sourceTextRef.current = next
    setSourceText(next)
    setCountMarkdown(next)
  }, [])

  const findReplace = useEditorFindReplace({
    editor,
    docTick,
    sourceMode,
    sourceText,
    onSourceChange: handleSourceChange,
    textareaRef: sourceTextareaRef,
    containerRef: bodyScrollRef,
  })

  const toggleSourceMode = useCallback(() => {
    if (!editor) return
    clearCountTimer()
    if (!sourceModeRef.current) {
      const md = (editor.storage as { markdown?: { getMarkdown: () => string } }).markdown?.getMarkdown() ?? ''
      setSourceText(md)
      setCountMarkdown(md)
      setSourceMode(true)
      setSlashTrigger(null)
    } else {
      seedingRef.current = true
      editor.commands.setContent(sourceTextRef.current)
      seedingRef.current = false
      setSourceMode(false)
      setDocTick((t) => t + 1)
    }
  }, [clearCountTimer, editor])

  const save = useCallback(
    async (opts?: { silent?: boolean; navigateOnCreate?: boolean }): Promise<boolean> => {
      if (!editor || savingRef.current) return false
      clearCountTimer()
      const md = getLiveMarkdown()
      setCountMarkdown(md)
      if (!existing && !md.trim()) {
        if (!opts?.silent) toast('内容为空')
        return false
      }
      const seqAtStart = editSeqRef.current
      savingRef.current = true
      setSaving(true)
      setSaveFailed(false)
      try {
        // 保存统一走 saveMarkdownDoc：内容变了就换 hash，同步才会把新正文当成新本体上传
        // （旧实现在这里复用 existing.hash，远端 sync.json 里的 hash 一直没变，正文永远停在第一版）
        const saved = await saveMarkdownDoc({ doc: existing, title, markdown: md })
        loadedDocIdRef.current = saved.id
        setExisting(saved)
        if (existing) {
          if (editSeqRef.current === seqAtStart) setTitle(saved.title)
          if (!opts?.silent) toast('已保存')
        } else {
          if (!opts?.silent) toast('文档已创建')
        }
        clearMdDraft(mdDraftKey(saved.id))
        clearMdDraft(draftKey)
        if (editSeqRef.current === seqAtStart) {
          dirtyRef.current = false
          setDirty(false)
        } else if (dirtyRef.current) {
          writeMdDraft(draftKey, {
            title: titleRef.current,
            markdown: getLiveMarkdown(),
            savedAt: Date.now(),
            baseHash: saved.hash,
          })
        }
        if (!docId && opts?.navigateOnCreate !== false && !pendingLeaveRef.current && !dirtyRef.current) {
          navigate(`/docs/edit/${saved.id}`, { replace: true, state: { createdDocId: saved.id } })
        }
        return true
      } catch {
        setSaveFailed(true)
        if (!opts?.silent) toast('保存失败，请重试')
        return false
      } finally {
        savingRef.current = false
        setSaving(false)
      }
    },
    [clearCountTimer, editor, existing, title, toast, navigate, docId, draftKey, getLiveMarkdown],
  )
  saveRef.current = save

  const flushDraft = useCallback(() => {
    if (!dirtyRef.current) return
    writeMdDraft(draftKey, {
      title: titleRef.current,
      markdown: getLiveMarkdown(),
      savedAt: Date.now(),
      baseHash: baseHashRef.current,
    })
  }, [draftKey, getLiveMarkdown])

  // 500ms 写本地草稿，正文停笔 1800ms 后自动保存到文档库。
  useEffect(() => {
    if (!ready || !dirty) return
    const draftTimer = window.setTimeout(flushDraft, 500)
    const hasBody = Boolean(existing || countMarkdown.trim() || (!sourceModeRef.current && editor && !editor.isEmpty))
    const autoTimer = hasBody && !leaveOpen
      ? window.setTimeout(() => {
          void saveRef.current?.({ silent: true })
        }, 1800)
      : null
    return () => {
      window.clearTimeout(draftTimer)
      if (autoTimer != null) window.clearTimeout(autoTimer)
    }
  }, [ready, dirty, title, docTick, countMarkdown, existing, leaveOpen, flushDraft, editor])

  const restoreDraft = useCallback(() => {
    if (!draftCandidate || !editor) return
    seedingRef.current = true
    editor.commands.setContent(draftCandidate.markdown)
    seedingRef.current = false
    setSourceText(draftCandidate.markdown)
    editSeqRef.current += 1
    setTitle(draftCandidate.title)
    setCountMarkdown(draftCandidate.markdown)
    dirtyRef.current = true
    setDirty(true)
    setDraftCandidate(null)
  }, [draftCandidate, editor])

  const discardDraft = useCallback(() => {
    clearMdDraft(draftKey)
    setDraftCandidate(null)
  }, [draftKey])

  // 仅在存在未保存更改时阻止关闭/刷新标签页
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return
      flushDraft()
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onUnload)
    window.addEventListener('pagehide', flushDraft)
    return () => {
      flushDraft()
      window.removeEventListener('beforeunload', onUnload)
      window.removeEventListener('pagehide', flushDraft)
    }
  }, [flushDraft])

  // 应用内路由离开守卫
  const requestLeave = useCallback((proceed: () => void, reset?: () => void) => {
    pendingLeaveRef.current = { proceed, reset }
    setLeaveOpen(true)
  }, [])

  useEffect(() => {
    return registerUnsavedGuard((proceed) => {
      if (!dirtyRef.current) return false
      if (!pendingLeaveRef.current) requestLeave(proceed)
      return true
    }, navigate)
  }, [navigate, requestLeave])

  const blocker = useBlocker(({ historyAction }) => historyAction === 'POP' && dirtyRef.current)
  useEffect(() => {
    if (blocker.state === 'blocked') requestLeave(blocker.proceed, blocker.reset)
  }, [blocker, requestLeave])

  const closeLeave = () => {
    pendingLeaveRef.current?.reset?.()
    pendingLeaveRef.current = null
    setLeaveOpen(false)
  }

  const proceedLeave = () => {
    const pending = pendingLeaveRef.current
    pendingLeaveRef.current = null
    setLeaveOpen(false)
    pending?.proceed()
  }

  return (
    <div
      ref={editorPageRef}
      className="h-full max-md:max-h-[var(--editor-viewport-height,100%)] flex flex-col bg-surface"
      style={{
        paddingTop: 'var(--safe-top)',
        paddingLeft: 'var(--safe-left)',
        paddingRight: 'var(--safe-right)',
      }}
    >
      {/* 顶栏 */}
      <header className="glass shrink-0 flex items-center gap-2 h-14 px-3 md:px-4 border-b border-outline/70">
        <button
          aria-label="返回文档库"
          onClick={() => guardNavigation(() => navigate('/docs'))}
          className="grid place-items-center w-10 h-10 rounded-md text-on-surface-2 hover:bg-surface-3 hover:text-on-surface transition-colors"
        >
          <ArrowLeft size={19} />
        </button>
        <input
          value={title}
          onChange={(e) => { editSeqRef.current += 1; dirtyRef.current = true; titleRef.current = e.target.value; setTitle(e.target.value); setDirty(true) }}
          placeholder="文档标题"
          className="flex-1 min-w-0 bg-transparent outline-none text-base font-semibold"
        />
        <span
          className={cn('text-xs sm:text-xs tabular-nums shrink-0', dirty ? 'text-p1' : 'text-on-surface-2')}
          aria-live="polite"
        >
          {saving ? '保存中…' : saveFailed ? '保存失败' : dirty ? '已编辑' : existing ? '已保存' : '新文档'}
        </span>
        <Button
          size="sm"
          aria-label="切换到阅读模式"
          onClick={() => {
            void (async () => {
              if (!loadedDocIdRef.current || dirtyRef.current) {
                const ok = await save({ navigateOnCreate: false })
                if (!ok) return
              }
              const targetId = loadedDocIdRef.current ?? existing?.id
              if (targetId) navigate(`/docs/${targetId}`)
            })()
          }}
        >
          <Eye size={16} /> <span className="hidden sm:inline">阅读</span>
        </Button>
        <Button
          size="sm"
          aria-label="分享 / 导出 Markdown"
          onClick={() => {
            const md = getLiveMarkdown()
            if (!md.trim()) { toast('内容为空'); return }
            void shareMarkdown(title, md).then((msg) => { if (msg) toast(msg) }).catch(() => toast('分享失败，请重试'))
          }}
        >
          <Share2 size={16} /> <span className="hidden sm:inline">分享</span>
        </Button>
      </header>

      {/* 源码保真提示 */}
      {ready && lossyNotice && sourceMode && (
        <div
          role="status"
          className="shrink-0 flex flex-wrap items-center gap-2 px-3 md:px-6 py-2 bg-surface-2 border-b border-outline/70 text-xs text-on-surface-2"
        >
          <span className="flex-1 min-w-0">
            检测到内联 HTML / 脚注 / 引用链接等语法，已自动以源码模式打开以保留原格式（未编辑不会覆盖原文件）。
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button variant="outline" size="sm" onClick={() => { setLossyNotice(false); toggleSourceMode() }}>仍用富文本</Button>
            <Button variant="ghost" size="sm" onClick={() => setLossyNotice(false)}>知道了</Button>
          </div>
        </div>
      )}

      {/* 本地草稿恢复提示 */}
      {ready && draftCandidate && (
        <div
          role="status"
          className="shrink-0 flex flex-wrap items-center gap-2 px-3 md:px-6 py-2 bg-primary-soft/60 border-b border-outline/70 text-caption"
        >
          <span className="text-on-surface flex-1 min-w-0 truncate">
            发现 {formatDraftTime(draftCandidate.savedAt)} 的未保存本地草稿
            {draftCandidate.title ? `《${draftCandidate.title}》` : ''}，是否恢复？
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button variant="primary" size="sm" onClick={restoreDraft}>恢复草稿</Button>
            <Button variant="outline" size="sm" onClick={discardDraft}>丢弃</Button>
          </div>
        </div>
      )}

      {/* 工具栏 */}
      {editor && (
        <MdEditorToolbar
          editor={editor}
          marks={marks}
          sourceMode={sourceMode}
          moreTools={moreTools}
          onToggleMoreTools={() => setMoreTools((value) => !value)}
          saveFailed={saveFailed}
          onSave={() => void save()}
          findOpen={findReplace.open}
          onOpenFind={() => findReplace.openFind(true)}
          outlineOpen={outlineOpen}
          onToggleOutline={() => setOutlineOpen((v) => !v)}
          focusMode={focusMode}
          onToggleFocus={() => setFocusMode((v) => !v)}
          typewriterMode={typewriterMode}
          onToggleTypewriter={() => setTypewriterMode((v) => !v)}
          onToggleSourceMode={toggleSourceMode}
          editorWidthPct={editorWidthPct}
          onChangeWidthPct={(pct) => {
            setEditorWidthPct(pct)
            try { localStorage.setItem('ws-md-editor-width', String(pct)) } catch { /* ignore */ }
            if (existing?.hash) {
              void getPosition(existing.hash).then((pos) => {
                const base = pos?.settings ?? DEFAULT_SETTINGS
                return saveDocSettings(existing.hash, { ...base, widthPct: pct })
              })
            }
          }}
          imageInputRef={imageInputRef}
          onInsertImages={(files) => void insertImages(files)}
        />
      )}

      <EditorFindReplaceBar
        open={findReplace.open}
        focusTick={findReplace.focusTick}
        showReplace={findReplace.showReplace}
        onToggleReplace={() => findReplace.setShowReplace((v) => !v)}
        query={findReplace.query}
        replaceText={findReplace.replaceText}
        caseSensitive={findReplace.caseSensitive}
        active={findReplace.active}
        total={findReplace.total}
        onQueryChange={findReplace.setQuery}
        onReplaceTextChange={findReplace.setReplaceText}
        onToggleCase={findReplace.toggleCase}
        onNext={findReplace.onNext}
        onPrev={findReplace.onPrev}
        onReplaceCurrent={findReplace.onReplaceCurrent}
        onReplaceAll={findReplace.onReplaceAll}
        onClose={findReplace.closeFind}
      />

      {/* 选中文字后的浮条：四色高亮 + 转任务 */}
      {editor && !sourceMode && <MdEditorBubbleMenu editor={editor} title={title} toast={toast} />}

      {/* 编辑区：可选实时大纲 + 全屏书写 */}
      <div className="flex-1 flex min-h-0">
        {outlineOpen && (
          <MdOutlinePanel
            markdown={countMarkdown}
            onClose={() => setOutlineOpen(false)}
            onSelectHeading={(headingIndex) => {
              if (!sourceMode) {
                scrollEditorToHeading(bodyScrollRef.current, headingIndex)
                return
              }
              const ta = sourceTextareaRef.current
              if (!ta) return
              const regex = /^ {0,3}#{1,6}\s.*$/gm
              let m: RegExpExecArray | null
              let count = 0
              while ((m = regex.exec(sourceTextRef.current)) !== null) {
                if (count === headingIndex) {
                  ta.focus()
                  ta.setSelectionRange(m.index, m.index + m[0].length)
                  break
                }
                count++
              }
            }}
          />
        )}

        <div
          ref={bodyScrollRef}
          className={cn('flex-1 overflow-y-auto min-h-0', focusMode && !sourceMode && 'typora-focus-mode')}
        >
          <div
            className="reader-prose mx-auto py-8 min-h-full"
            style={{ ['--reader-width' as string]: `${editorWidthPct}%` }}
          >
            {ready && editor ? (
              sourceMode ? (
                <textarea
                  ref={sourceTextareaRef}
                  value={sourceText}
                  onChange={(e) => handleSourceChange(e.target.value)}
                  aria-label="Markdown 源码编辑器"
                  placeholder="在此直接编辑 Markdown 源码…"
                  spellCheck={false}
                  className="w-full min-h-[65dvh] bg-transparent font-mono text-caption leading-[1.75] text-on-surface outline-none resize-none"
                />
              ) : (
                <>
                  <EditorContent editor={editor} />
                  <SlashCommandMenu
                    editor={editor}
                    trigger={slashTrigger}
                    onExecute={(id, range) => {
                      executeSlashCommand(editor, id, range)
                      setSlashTrigger(null)
                    }}
                    onDismiss={() => setSlashTrigger(null)}
                  />
                </>
              )
            ) : (
              <p className="text-caption text-on-surface-2">载入中…</p>
            )}
          </div>
        </div>
      </div>
      <MarkdownWordCount markdown={countMarkdown} />

      <MdLeaveConfirmDialog
        open={leaveOpen}
        saving={saving}
        onClose={closeLeave}
        onDiscard={() => {
          clearMdDraft(draftKey)
          dirtyRef.current = false
          setDirty(false)
          proceedLeave()
        }}
        onSaveAndLeave={() => {
          void (async () => {
            const ok = await save({ navigateOnCreate: false })
            if (ok && !dirtyRef.current) proceedLeave()
          })()
        }}
      />
    </div>
  )
}
