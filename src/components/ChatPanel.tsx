import { memo, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, SendHorizontal, X } from 'lucide-react'
import { formatChatTime, linkifyText, MAX_CHAT_LENGTH, type ChatMessage } from '../call/chat'
import type { TileColor } from '../media/tileColors'
import { CallIcon } from './CallIcon'

function messageKey(message: ChatMessage) {
  return `${message.local ? 'local' : message.senderUid}:${message.id}`
}

export function ChatPanel({ id, messages, localColor, onSend, onClose }: {
  id: string; messages: ChatMessage[]; localColor?: TileColor
  onSend: (text: string) => boolean; onClose: () => void
}) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const header = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const nearBottom = useRef(true)
  const lastMessageKey = useRef<string | undefined>(undefined)
  const lastLocalId = useRef<string | undefined>(undefined)
  const [newMessages, setNewMessages] = useState(false)
  const [draft, setDraft] = useState('')

  useLayoutEffect(() => {
    const panel = dialog.current!
    const narrow = matchMedia('(max-width: 760px)')
    function open() {
      panel.close()
      if (narrow.matches) panel.showModal()
      else panel.show()
      closeButton.current?.focus()
    }
    open()
    narrow.addEventListener('change', open)
    return () => {
      narrow.removeEventListener('change', open)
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

  return <dialog ref={dialog} id={id} className="chat-panel" aria-labelledby={titleId}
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
          message={message} color={message.senderColor ?? (message.local ? localColor : undefined) ?? 'sky'} />)}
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
}

const ChatBubble = memo(function ChatBubble({ message, color }: { message: ChatMessage; color: TileColor }) {
  return <div className={`chat-row ${message.local ? 'chat-row-local' : 'chat-row-remote'}`}>
    <div className="chat-bubble" data-tile-color={color}>
      <p className="chat-sender">{message.senderName}</p>
      <p className="chat-body">
        <span className="chat-text">{linkifyText(message.text).map((segment, index) => segment.type === 'link'
          ? <a key={index} href={segment.href} target="_blank" rel="noopener noreferrer">{segment.value}</a>
          : segment.value)}</span>
        <time className="chat-time" dateTime={new Date(message.sentAt).toISOString()}>{formatChatTime(message.sentAt)}</time>
      </p>
    </div>
  </div>
})
