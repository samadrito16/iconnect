import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'

export type Choice<T extends string | number> = { value: T; label: string }

export function ChoicePicker<T extends string | number>({ label, value, options, onChange, className, leadingAction, hint, disabled, displayLabel }: {
  label: string; value: T; options: Choice<T>[]; onChange: (value: T) => void; className: string
  leadingAction?: ReactNode; hint?: string; disabled?: boolean; displayLabel?: string
}) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const search = useRef({ text: '', time: 0 })
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ above: false, maxHeight: 230 })
  const [active, setActive] = useState(0)
  const current = Math.max(0, options.findIndex(option => option.value === value))

  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  useEffect(() => {
    if (!open || !menu.current) return
    const option = menu.current.children[active] as HTMLElement | undefined
    if (option) {
      if (option.offsetTop < menu.current.scrollTop) menu.current.scrollTop = option.offsetTop
      else if (option.offsetTop + option.offsetHeight > menu.current.scrollTop + menu.current.clientHeight) {
        menu.current.scrollTop = option.offsetTop + option.offsetHeight - menu.current.clientHeight
      }
    }
  }, [active, open])

  function show() {
    const bounds = root.current?.getBoundingClientRect()
    if (bounds) {
      const scrollArea = root.current?.closest('[data-picker-boundary]')
      const boundary = scrollArea?.getBoundingClientRect()
      const topInset = scrollArea ? Number.parseFloat(getComputedStyle(scrollArea).scrollPaddingTop) || 0 : 0
      const below = Math.min(window.innerHeight, boundary?.bottom ?? Infinity) - bounds.bottom - 8
      const above = bounds.top - Math.max(0, (boundary?.top ?? 0) + topInset) - 8
      const openAbove = below < Math.min(230, options.length * 39 + 12) && above > below
      setPosition({ above: openAbove, maxHeight: Math.min(230, Math.max(0, openAbove ? above : below)) })
    }
    setActive(current)
    setOpen(true)
  }

  function choose(index: number) {
    const choice = options[index]
    if (!choice) return
    setOpen(false)
    if (index !== current) onChange(choice.value)
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) show()
      else setActive(index => Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))))
    } else if (event.key === 'Home' || event.key === 'End') {
      if (!open) return
      event.preventDefault()
      setActive(event.key === 'Home' ? 0 : options.length - 1)
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      if (open && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
      }
      setOpen(false)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (open) choose(active)
      else show()
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && open) {
      const now = Date.now()
      const text = (now - search.current.time < 700 ? search.current.text : '') + event.key.toLowerCase()
      search.current = { text, time: now }
      const index = options.findIndex(choice => choice.label.toLowerCase().startsWith(text))
      if (index >= 0) setActive(index)
    }
  }

  return <div className={className}>
    <span className="field-label" id={`${id}-label`}>{label}</span>
    <div className="choice-control" ref={root}>
      {leadingAction}
      <button type="button" className="choice-trigger" role="combobox" aria-labelledby={`${id}-label`}
        aria-expanded={open} aria-haspopup="listbox" aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open ? `${id}-option-${active}` : undefined} disabled={disabled}
        onClick={() => open ? setOpen(false) : show()} onKeyDown={onKeyDown} onBlur={() => setOpen(false)}>
        <span className="choice-value">{displayLabel ?? options[current]?.label}</span>
        <ChevronDown className="choice-chevron" size={17} aria-hidden="true" />
      </button>
      {open && <div ref={menu} className={`choice-menu${position.above ? ' above' : ''}`} id={`${id}-list`}
        role="listbox" aria-labelledby={`${id}-label`} style={{ maxHeight: position.maxHeight }}>
        {options.map((option, index) => <div key={option.value} id={`${id}-option-${index}`} role="option"
          aria-selected={index === current} className={`choice-option${index === active ? ' highlighted' : ''}`}
          onMouseMove={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(index)}>
          <span>{option.label}</span>{index === current && <Check size={16} aria-hidden="true" />}
        </div>)}
        {hint && <div className="device-hint" role="presentation">{hint}</div>}
      </div>}
    </div>
  </div>
}
