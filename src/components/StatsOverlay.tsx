import { useRef, useState } from 'react'
import type { CallSettings } from '../settings'
import { connectionReport } from '../webrtc/diagnostics'
import { iceDiagnosticLines } from '../webrtc/iceDiagnostics'
import type { PeerView } from '../webrtc/peer'

const roleLabels: Record<string, string> = { camera: 'camera', screen: 'screen' }
const unavailable = '—'

export function StatsOverlay({ members, peers, retry, settings }: {
  members: { uid: string; name: string }[]; peers: Record<string, PeerView>; retry: (uid: string) => void; settings: CallSettings
}) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle')
  const [manualReport, setManualReport] = useState('')
  const reportField = useRef<HTMLTextAreaElement>(null)
  async function copyReport() {
    const report = connectionReport(settings, members.map(member => peers[member.uid]))
    try {
      await navigator.clipboard.writeText(report)
      setCopyState('copied')
    } catch {
      setManualReport(report)
      setCopyState('manual')
      requestAnimationFrame(() => reportField.current?.select())
    }
  }
  return <details className="stats-overlay" open>
    <summary>Connection stats</summary>
    <button type="button" className="stats-copy" onClick={() => void copyReport()}>Copy diagnostics</button>
    <span className="stats-copy-status" role="status">{copyState === 'copied' ? 'Copied. Paste it into chat.' : copyState === 'manual' ? 'Select and copy the report below.' : ''}</span>
    {copyState === 'manual' && <textarea ref={reportField} aria-label="Diagnostics report" readOnly value={manualReport} />}
    {members.length === 0 && <p>Waiting for a peer.</p>}
    {members.map(({ uid, name }) => {
      const peer = peers[uid]
      const stats = peer?.stats
      const slowRelay = stats?.route === 'Relay' &&
        ((stats.rtt !== undefined && stats.rtt > 350) || (stats.availableMbps !== undefined && stats.availableMbps < 1))
      const bandwidthLimitedScreen = stats?.video.some(video =>
        video.direction === 'Sent' && video.role === 'screen' && video.limitation === 'bandwidth')
      return <section key={uid} className="stats-peer" aria-label={`Connection to ${name}`}>
        <h2>{name}</h2>
        <dl className="stats-metrics">
          <div><dt>Route</dt><dd>{stats?.route ?? unavailable}</dd></div>
          {stats?.relayTransport && <div><dt>TURN transport</dt><dd>{stats.relayTransport}</dd></div>}
          <div><dt>RTT</dt><dd>{stats?.rtt === undefined ? unavailable : `${Math.round(stats.rtt)} ms`}</dd></div>
          <div><dt>WebRTC path estimate</dt><dd>{stats?.availableMbps === undefined ? unavailable : `${stats.availableMbps.toFixed(2)} Mbps`}</dd></div>
        </dl>
        {stats?.ice && <details className="stats-ice">
          <summary>ICE connection details</summary>
          <pre>{iceDiagnosticLines(stats.ice).join('\n')}</pre>
        </details>}
        {slowRelay && <div className="stats-advice">
          <p>The browser reports high relay latency or low available bandwidth. Try another network or retry the connection.</p>
          <button type="button" onClick={() => retry(uid)}>Retry connection</button>
        </div>}
        {bandwidthLimitedScreen && <p className="stats-advice">
          WebRTC reports a bandwidth limit for screen sharing. Preserving detail can reduce FPS. The bitrate setting is a ceiling.
        </p>}
        {!stats?.video.length && <p>Waiting for video stats.</p>}
        {stats?.video.map(video => <div className="stats-stream" key={video.id}>
          <h3>{video.direction} {roleLabels[video.role ?? ''] ?? 'video'}</h3>
          <dl className="stats-metrics">
            {video.capture && <div><dt>Capture</dt><dd>
              {video.capture.width && video.capture.height ? `${video.capture.width} × ${video.capture.height}` : unavailable}
              {video.capture.fps === undefined ? '' : ` · ${video.capture.fps.toFixed(1)} fps`}
            </dd></div>}
            {video.sendSettings && <div><dt>Track settings</dt><dd>
              {video.sendSettings.width && video.sendSettings.height ? `${video.sendSettings.width} × ${video.sendSettings.height}` : unavailable}
              {video.sendSettings.fps === undefined ? '' : ` · ${video.sendSettings.fps} fps`}
            </dd></div>}
            <div><dt>Resolution</dt><dd>{video.width && video.height ? `${video.width} × ${video.height}` : unavailable}</dd></div>
            <div><dt>FPS</dt><dd>{video.fps?.toFixed(1) ?? unavailable}</dd></div>
            <div><dt>Bitrate</dt><dd>{video.mbps === undefined ? unavailable : `${video.mbps.toFixed(2)} Mbps`}</dd></div>
            <div><dt>Codec</dt><dd>{video.codec?.replace(/^video\//i, '') ?? unavailable}</dd></div>
            {video.direction === 'Sent' && <div><dt>Encoder</dt><dd>{video.encoder || unavailable}</dd></div>}
            {video.sendSettings && <div><dt>Sender target</dt><dd>{video.sendSettings.maxFps ?? unavailable} fps · {video.sendSettings.maxMbps ?? unavailable} Mbps</dd></div>}
            {video.sendSettings?.scale !== undefined && <div><dt>Resolution scale</dt><dd>{video.sendSettings.scale.toFixed(2)}×</dd></div>}
            {video.packetLossPercent !== undefined && <div><dt>Packet loss</dt><dd>{video.packetLossPercent.toFixed(1)}%</dd></div>}
            {video.framesDropped !== undefined && <div><dt>Dropped frames (total)</dt><dd>{video.framesDropped}{video.framesDroppedDelta ? ` (+${video.framesDroppedDelta} / 2s)` : ''}</dd></div>}
            {video.limitation ? <div><dt>Limit</dt><dd>{video.limitation === 'cpu' ? 'CPU' : video.limitation === 'bandwidth' ? 'Bandwidth' : 'Other'}</dd></div>
              : video.direction === 'Received' && video.role === 'screen' ? <div><dt>Limit</dt><dd>Measured on sender</dd></div> : null}
          </dl>
        </div>)}
      </section>
    })}
  </details>
}
