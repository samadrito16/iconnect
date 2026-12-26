import { useCallback, useEffect, useRef, useState } from 'react'
import { Settings } from 'lucide-react'
import { Lobby } from './screens/Lobby'
import { CallRoom } from './screens/CallRoom'
import { SettingsModal } from './components/SettingsModal'
import { desktopApp, desktopWebInvite, setupError } from './config'
import { desktopInvite, validRoom } from './room'
import { applyTheme, loadSettings, saveSettings, type CallSettings } from './settings'
import { CallSession, initialView } from './call/session'

export default function App() {
  const [room, setRoom] = useState(() => new URLSearchParams(location.search).get('room') ?? '')
  const [inviteInput, setInviteInput] = useState('')
  const [view, setView] = useState(initialView)
  const [call, setCall] = useState<{ session: CallSession; local: MediaStream; name: string; invite: string }>()
  const [settings, setSettings] = useState<CallSettings>(loadSettings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const active = useRef<CallSession | undefined>(undefined)
  const settingsTrigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    applyTheme(settings.theme)
  }, [settings.theme])

  useEffect(() => {
    const pageHide = () => active.current?.close()
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        active.current = undefined
        setCall(undefined)
        setView(initialView())
        setInviteInput('')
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
    const inviteUrl = new URL(desktopWebInvite || url)
    inviteUrl.searchParams.set('room', id)
    inviteUrl.searchParams.delete('stats')
    const invite = desktopApp && !desktopWebInvite ? desktopInvite(id) : inviteUrl.href
    setRoom(id)
    setInviteInput('')
    setView(initialView())
    const session = new CallSession(id, name, local, setView, settings)
    active.current = session
    setCall({ session, local, name, invite })
    void session.connect()
  }

  function leave() {
    active.current?.close()
    active.current = undefined
    const url = new URL(location.href)
    url.searchParams.delete('room')
    history.replaceState(null, '', url)
    setRoom('')
    setInviteInput('')
    setCall(undefined)
    setView(initialView())
  }

  const settingsButton = <button ref={settingsTrigger} type="button" className="button header-icon"
    aria-label="Settings" title="Settings"
    aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(true)}>
    <Settings size={18} aria-hidden="true" />
  </button>

  return <div className="app-backdrop">
    <div className={call ? 'in-call' : 'app-window'}>
      {call ? <CallRoom {...call} view={view} settings={settings} settingsButton={settingsButton} leave={leave} /> : <>
        <header className="site-header">
          <div className="brand">
            <img className="brand-mark" src={`${import.meta.env.BASE_URL}iconnect-logo.svg`} alt="" width="48" height="48" />
            <div className="brand-text">
              <span className="brand-name">iConnect</span>
              <span className="brand-context">Video rooms</span>
            </div>
          </div>
          {settingsButton}
        </header>
        {room && !validRoom(room) && <p className="invalid-room" role="alert">This invite link is invalid. Paste a valid link or create a room.</p>}
        <Lobby room={validRoom(room) ? room : undefined} inviteInput={inviteInput} onInviteChange={setInviteInput}
          error={setupError()} settings={settings} join={join} />
      </>}
    </div>
    <SettingsModal open={settingsOpen} settings={settings} inCall={Boolean(call)} teamId={call ? view.teamCode : undefined} onChange={updateSettings} onClose={closeSettings} />
  </div>
}
