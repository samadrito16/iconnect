import { memo, useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, Download, FileText, SendHorizontal, X } from 'lucide-react'
import {
  formatChatTime, formatFileSize, linkifyText, MAX_CHAT_LENGTH, mediaKindForMime,
  type ChatAttachment, type ChatMessage,
} from '../call/chat'
import type { TileColor } from '../media/tileColors'
import { CallIcon } from './CallIcon'

function messageKey(message: ChatMessage) {
  return `${message.local ? 'local' : message.senderUid}:${message.id}`
}

export function ChatPanel({ id, messages, localColor, onSend, onRetry, onClose }: {
  id: string; messages: ChatMessage[]; localColor?: TileColor
  onSend: (text: string) => boolean; onRetry: (id: string) => void; onClose: () => void
}) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const preview = useRef<HTMLDialogElement>(null)
  const syncChatMode = useRef<() => void>(() => {})
  const previewTrigger = useRef<HTMLButtonElement>(null)
  const header = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const nearBottom = useRef(true)
  const lastMessageKey = useRef<string | undefined>(undefined)
  const lastLocalId = useRef<string | undefined>(undefined)
  const [newMessages, setNewMessages] = useState(false)
  const [draft, setDraft] = useState('')
  const [lightbox, setLightbox] = useState<ChatAttachment | null>(null)

  const openPreview = useCallback((attachment: ChatAttachment, trigger: HTMLButtonElement) => {
    previewTrigger.current = trigger
    setLightbox(attachment)
  }, [])

  useLayoutEffect(() => {
    if (!lightbox) return
    const modal = preview.current!
    modal.showModal()
    return () => {
      modal.close()
      syncChatMode.current()
      previewTrigger.current?.focus({ preventScroll: true })
    }
  }, [lightbox])

  useLayoutEffect(() => {
    const panel = dialog.current!
    const narrow = matchMedia('(max-width: 760px)')
    function sync() {
      if (preview.current?.open || (panel.open && panel.matches(':modal') === narrow.matches)) return
      const active = document.activeElement
      panel.close()
      if (narrow.matches) panel.showModal()
      else panel.show()
      if (active instanceof HTMLElement && panel.contains(active)) active.focus({ preventScroll: true })
      else closeButton.current?.focus()
    }
    syncChatMode.current = sync
    sync()
    narrow.addEventListener('change', sync)
    return () => {
      syncChatMode.current = () => {}
      narrow.removeEventListener('change', sync)
      panel.close()
    }
  }, [])

  useLayoutEffect(() => {
    const field = composer.current!
    field.style.height = 'auto'
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`
  }, [draft])

  useLayoutEffect(() => {
    const panel = dialog.current!
    const top = header.current!
    const bottom = composer.current!.form!
    const feed = log.current!
    const updateInsets = () => {
      panel.style.setProperty('--chat-header-height', `${top.offsetHeight}px`)
      panel.style.setProperty('--chat-composer-height', `${bottom.offsetHeight}px`)
      if (nearBottom.current) feed.scrollTop = feed.scrollHeight
    }
    updateInsets()
    const observer = new ResizeObserver(updateInsets)
    observer.observe(top)
    observer.observe(bottom)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const feed = log.current!
    const latest = messages.at(-1)
    const key = latest && messageKey(latest)
    if (key === lastMessageKey.current) return
    lastMessageKey.current = key
    const latestLocalId = messages.findLast(message => message.local)?.id
    const sentLocally = latestLocalId !== undefined && latestLocalId !== lastLocalId.current
    lastLocalId.current = latestLocalId
    if (sentLocally || nearBottom.current) {
      feed.scrollTop = feed.scrollHeight
      nearBottom.current = true
      setNewMessages(false)
    } else {
      setNewMessages(true)
    }
  }, [messages])

  function submit() {
    if (!onSend(draft)) return
    setDraft('')
    composer.current?.focus()
  }

  function scrollToLatest() {
    const feed = log.current!
    feed.focus({ preventScroll: true })
    feed.scrollTo({ top: feed.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }

  return <>
    <dialog ref={dialog} id={id} className="chat-panel" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose() }}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
      onClick={event => {
        if (event.target !== event.currentTarget) return
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) onClose()
      }}>
      <header ref={header} className="chat-header">
        <h2 id={titleId}><CallIcon name="chat" /> Chat</h2>
        <button ref={closeButton} type="button" className="button header-icon chat-action" aria-label="Close chat" onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="chat-feed">
        <div ref={log} className="chat-log" role="log" aria-live="polite" aria-label="Chat messages" tabIndex={0}
          onScroll={event => {
            const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
            nearBottom.current = scrollHeight - scrollTop - clientHeight < 64
            if (nearBottom.current) setNewMessages(false)
          }}>
          {messages.length === 0 && <p className="chat-empty">No messages yet.</p>}
          {messages.map(message => <ChatBubble key={messageKey(message)}
            message={message} color={message.senderColor ?? (message.local ? localColor : undefined) ?? 'sky'}
            onPreviewImage={openPreview} onRetry={onRetry} />)}
        </div>
        {newMessages && <button type="button" className="button primary chat-new" onClick={scrollToLatest}>
          <ArrowDown size={15} aria-hidden="true" /> New messages
        </button>}
      </div>
      <form className="chat-composer" onSubmit={event => { event.preventDefault(); submit() }}>
        <textarea ref={composer} aria-label="Chat message" rows={1} maxLength={MAX_CHAT_LENGTH}
          placeholder="Message everyone…" value={draft} onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit()
            }
          }} />
        <button type="submit" className="button primary chat-action" aria-label="Send message" disabled={!draft.trim()}>
          <SendHorizontal size={18} aria-hidden="true" />
        </button>
        {draft.length > 850 && <span className="chat-counter">{draft.length}/{MAX_CHAT_LENGTH}</span>}
      </form>
    </dialog>
    {lightbox && <dialog ref={preview} className="media-lightbox"
        onCancel={event => { event.preventDefault(); setLightbox(null) }}
        aria-label={lightbox.name}
        onClick={event => { if (event.target === event.currentTarget) setLightbox(null) }}>
          <div className="media-lightbox-bar">
            <span className="media-lightbox-title">{lightbox.name}</span>
            <div className="media-lightbox-actions">
              <a className="button secondary media-lightbox-btn" href={lightbox.url} download={lightbox.name}>
                <Download size={15} aria-hidden="true" /> Download
              </a>
              <button type="button" className="button header-icon media-lightbox-close" aria-label="Close preview" autoFocus
                onClick={() => setLightbox(null)}>
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="media-lightbox-stage"
            onClick={event => { if (event.target === event.currentTarget) setLightbox(null) }}>
            <img className="media-lightbox-img" src={lightbox.url} alt={lightbox.name} />
          </div>
    </dialog>}
  </>
}

const ChatBubble = memo(function ChatBubble({ message, color, onPreviewImage, onRetry }: {
  message: ChatMessage; color: TileColor; onRetry: (id: string) => void; onPreviewImage: (attachment: ChatAttachment, trigger: HTMLButtonElement) => void
}) {
  const { attachment, preview, delivery } = message
  const kind = attachment ? mediaKindForMime(attachment.mime, attachment.name) : undefined

  return <div className={`chat-row ${message.local ? 'chat-row-local' : 'chat-row-remote'}`}>
    <div className="chat-bubble" data-tile-color={color}>
      <p className="chat-sender">{message.senderName}</p>
      {attachment && <div className="chat-attachment">
        {kind === 'image' && <button type="button" className="chat-media-image-btn"
          aria-label={`Preview ${attachment.name}`} onClick={event => onPreviewImage(attachment, event.currentTarget)}>
          <img className="chat-media-image" src={attachment.url} alt={attachment.name} />
        </button>}
        {kind === 'video' && <video className="chat-media-video" controls playsInline preload="metadata" src={attachment.url} />}
        {kind === 'audio' && <audio className="chat-media-audio" controls preload="metadata" src={attachment.url} />}
        <div className="chat-file-bar">
          {kind === 'file' && <FileText size={16} className="chat-file-icon" aria-hidden="true" />}
          <span className="chat-file-name" title={attachment.name}>{attachment.name}</span>
          <span className="chat-file-size">{formatFileSize(attachment.size)}</span>
          <a className="chat-file-download" href={attachment.url} download={attachment.name}
            aria-label={`Download ${attachment.name}`} title={`Download ${attachment.name}`}>
            <Download size={14} aria-hidden="true" />
          </a>
        </div>
      </div>}
      {message.text ? <p className="chat-body">
        <span className="chat-text">{linkifyText(message.text).map((segment, index) => segment.type === 'link'
          ? <a key={index} href={segment.href} target="_blank" rel="noopener noreferrer">{segment.value}</a>
          : segment.value)}</span>
        <time className="chat-time" dateTime={new Date(message.sentAt).toISOString()}>{formatChatTime(message.sentAt)}</time>
      </p> : <div className="chat-attachment-time">
        <time className="chat-time" dateTime={new Date(message.sentAt).toISOString()}>{formatChatTime(message.sentAt)}</time>
      </div>}
      {delivery && <div className="chat-delivery">
        {delivery.state === 'sending' && delivery.progress !== undefined &&
          <progress value={delivery.progress} max={100} aria-label="File upload progress" />}
        <span aria-live="polite">{delivery.state === 'sending' ? 'Sending' :
          delivery.state === 'delivered' ? 'Delivered' :
          delivery.state === 'partial' ? 'Partially delivered' :
          delivery.total === 0 ? 'No recipients' : 'Delivery failed'}
          {delivery.total > 0 && ` · ${delivery.received}/${delivery.total}`}
        </span>
        {delivery.retryable && <button type="button" className="button secondary" onClick={() => onRetry(message.id)}>
          Retry
        </button>}
      </div>}
      {preview && <a className="chat-link-preview" href={preview.url} target="_blank" rel="noopener noreferrer">
        <div className="chat-link-preview-body">
          {preview.siteName && <span className="chat-link-preview-site">{preview.siteName}</span>}
          {preview.title && <span className="chat-link-preview-title">{preview.title}</span>}
          {preview.description && <span className="chat-link-preview-desc">{preview.description}</span>}
        </div>
      </a>}
    </div>
  </div>
})
