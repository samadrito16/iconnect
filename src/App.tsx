import { useEffect, useRef, useState } from 'react'
import { Lobby } from './screens/Lobby'
import { CallRoom } from './screens/CallRoom'
import { setupError } from './config'
import { validRoom } from './room'
import { CallSession, initialView } from './call/session'

export default function App() {
  const [room, setRoom] = useState(() => new URLSearchParams(location.search).get('room') ?? '')
  const [view, setView] = useState(initialView)
  const [call, setCall] = useState<{ session: CallSession; local: MediaStream; name: string }>()
  const active = useRef<CallSession | undefined>(undefined)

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

  function join(id: string, name: string, local: MediaStream) {
    if (active.current) return
    const url = new URL(location.href)
    url.search = ''
    url.searchParams.set('room', id)
    history.replaceState(null, '', url)
    setRoom(id)
    setView(initialView())
    const session = new CallSession(id, name, local, setView)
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
      <div className="brand" aria-label="iConnect video rooms">
        <img className="brand-mark" src={`${import.meta.env.BASE_URL}iconnect.svg`} alt="" width="37" height="37" />
        <span>iConnect</span><span className="brand-divider" aria-hidden="true" /><span className="brand-context">Video rooms</span>
      </div>
    </header>
    {call ? <CallRoom {...call} view={view} leave={leave} /> : <>
      {room && !validRoom(room) && <p className="invalid-room" role="alert">This invite link is invalid. Paste a valid link or create a room.</p>}
      <Lobby room={validRoom(room) ? room : undefined} error={setupError()} join={join} />
    </>}
    </div>
  </div>
}
