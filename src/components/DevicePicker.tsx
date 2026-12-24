import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, Mic, Video } from 'lucide-react'

export function DevicePicker({ kind, label, devices, selected, hasAccess, disabled, pick }: {
  kind: 'videoinput' | 'audioinput'; label: string; devices: MediaDeviceInfo[]; selected?: string
  hasAccess: boolean; disabled: boolean; pick: (id?: string) => void
}) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const search = useRef({ text: '', time: 0 })
  const [open, setOpen] = useState(false)
  const [above, setAbove] = useState(false)
  const [active, setActive] = useState(0)
  const choices = [
    { id: '', label: 'System default' },
    ...devices.filter(device => device.kind === kind && device.deviceId && device.deviceId !== 'default')
      .map((device, index) => ({ id: device.deviceId, label: device.label || `${label} ${index + 1}` })),
  ]
  const current = Math.max(0, choices.findIndex(choice => choice.id === (selected ?? '')))
  const Icon = kind === 'videoinput' ? Video : Mic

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
      const needed = Math.min(240, choices.length * 44 + 12)
      const below = window.innerHeight - bounds.bottom
      setAbove(below < needed && bounds.top > below)
    }
    setActive(current)
    setOpen(true)
  }

  function choose(index: number) {
    const choice = choices[index]
    if (!choice) return
    setOpen(false)
    if (index !== current) pick(choice.id || undefined)
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) show()
      else setActive(index => Math.max(0, Math.min(choices.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))))
    } else if (event.key === 'Home' || event.key === 'End') {
      if (!open) return
      event.preventDefault()
      setActive(event.key === 'Home' ? 0 : choices.length - 1)
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      if (open && event.key === 'Escape') event.preventDefault()
      setOpen(false)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (open) choose(active)
      else show()
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && open) {
      const now = Date.now()
      const text = (now - search.current.time < 700 ? search.current.text : '') + event.key.toLowerCase()
      search.current = { text, time: now }
      const index = choices.findIndex(choice => choice.label.toLowerCase().startsWith(text))
      if (index >= 0) setActive(index)
    }
  }

  return <div className="device-picker" ref={root}>
    <span className="field-label" id={`${id}-label`}>{label}</span>
    <button type="button" className="device-trigger" role="combobox" aria-labelledby={`${id}-label`}
      aria-expanded={open} aria-haspopup="listbox" aria-controls={open ? `${id}-list` : undefined}
      aria-activedescendant={open ? `${id}-option-${active}` : undefined} disabled={disabled}
      onClick={() => open ? setOpen(false) : show()} onKeyDown={onKeyDown}>
      <span className="device-icon"><Icon size={17} strokeWidth={1.8} aria-hidden="true" /></span>
      <span className="device-value">{choices[current].label}</span>
      <ChevronDown className="device-chevron" size={17} aria-hidden="true" />
    </button>
    {open && <div ref={menu} className={`device-menu${above ? ' above' : ''}`} id={`${id}-list`}
      role="listbox" aria-labelledby={`${id}-label`}>
      {choices.map((choice, index) => <div key={choice.id} id={`${id}-option-${index}`} role="option"
        aria-selected={index === current} className={`device-option${index === active ? ' highlighted' : ''}`}
        onMouseMove={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(index)}>
        <span>{choice.label}</span>{index === current && <Check size={16} aria-hidden="true" />}
      </div>)}
      {choices.length === 1 && !hasAccess && <div className="device-hint" role="presentation">
        Enable camera and mic to see available devices.
      </div>}
    </div>}
  </div>
}
