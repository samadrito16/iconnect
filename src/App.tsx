import { useCallback, useEffect, useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { Lobby } from './screens/Lobby'
import { CallRoom } from './screens/CallRoom'
import { SettingsModal } from './components/SettingsModal'
import { setupError } from './config'
import { validRoom } from './room'
import { loadSettings, saveSettings, type CallSettings } from './settings'
import { CallSession, initialView } from './call/session'

export default function App() {
  const [room, setRoom] = useState(() => new URLSearchParams(location.search).get('room') ?? '')
  const [view, setView] = useState(initialView)
  const [call, setCall] = useState<{ session: CallSession; local: MediaStream; name: string }>()
  const [settings, setSettings] = useState<CallSettings>(loadSettings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const active = useRef<CallSession | undefined>(undefined)
  const settingsTrigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const pageHide = () => active.current?.close()
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        active.current = undefined
        setCall(undefined)
      }
    }
    window.addEventListener('pagehide', pageHide)
    window.addEventListener('pageshow', pageShow)
    return () => {
      window.removeEventListener('pagehide', pageHide)
      window.removeEventListener('pageshow', pageShow)
      active.current?.close()
    }
  }, [])

  function updateSettings(next: CallSettings) {
    setSettings(next)
    saveSettings(next)
    active.current?.updateSettings(next)
  }

  const closeSettings = useCallback(() => {
    setSettingsOpen(false)
    settingsTrigger.current?.focus()
  }, [])

  function join(id: string, name: string, local: MediaStream) {
    if (active.current) return
    const url = new URL(location.href)
    const showStats = url.searchParams.get('stats') === '1'
    url.search = ''
    url.searchParams.set('room', id)
    if (showStats) url.searchParams.set('stats', '1')
    history.replaceState(null, '', url)
    setRoom(id)
    setView(initialView())
    const session = new CallSession(id, name, local, setView, settings)
    active.current = session
    setCall({ session, local, name })
    void session.connect()
  }

  function leave() {
    active.current?.close()
    active.current = undefined
    setCall(undefined)
  }

  return <div className="app-backdrop">
    <div className={`app-window${call ? ' in-call' : ''}`}>
    <header className="site-header">
      <div className="brand">
        <img className="brand-mark" src={`${import.meta.env.BASE_URL}iconnect-logo.svg`} alt="" width="48" height="48" />
        <div className="brand-text">
          <span className="brand-name">iConnect</span>
          <span className="brand-context">Video rooms</span>
        </div>
      </div>
      <button ref={settingsTrigger} type="button" className="button secondary header-settings"
        aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(true)}>
        <SlidersHorizontal size={16} aria-hidden="true" /><span>Settings</span>
      </button>
    </header>
    {call ? <CallRoom {...call} view={view} settings={settings} leave={leave}
      setShowStats={showStats => updateSettings({ ...settings, showStats })} /> : <>
      {room && !validRoom(room) && <p className="invalid-room" role="alert">This invite link is invalid. Paste a valid link or create a room.</p>}
      <Lobby room={validRoom(room) ? room : undefined} error={setupError()} settings={settings} join={join} />
    </>}
    </div>
    {settingsOpen && <SettingsModal settings={settings} onChange={updateSettings} onClose={closeSettings} />}
  </div>
}
