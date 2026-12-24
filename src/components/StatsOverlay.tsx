import type { PeerView } from '../webrtc/peer'

const roleLabels: Record<string, string> = { camera: 'camera', screen: 'screen' }
const unavailable = '—'

export function StatsOverlay({ members, peers }: {
  members: { uid: string; name: string }[]; peers: Record<string, PeerView>
}) {
  return <details className="stats-overlay" open>
    <summary>Connection stats</summary>
    {members.length === 0 && <p>Waiting for a peer.</p>}
    {members.map(({ uid, name }) => {
      const stats = peers[uid]?.stats
      return <section key={uid} className="stats-peer" aria-label={`Connection to ${name}`}>
        <h2>{name}</h2>
        <dl className="stats-metrics">
          <div><dt>Route</dt><dd>{stats?.route ?? unavailable}</dd></div>
          <div><dt>RTT</dt><dd>{stats?.rtt === undefined ? unavailable : `${Math.round(stats.rtt)} ms`}</dd></div>
          <div><dt>Local upload estimate</dt><dd>{stats?.availableMbps === undefined ? unavailable : `${stats.availableMbps.toFixed(1)} Mbps`}</dd></div>
        </dl>
        {!stats?.video.length && <p>Waiting for video stats.</p>}
        {stats?.video.map(video => <div className="stats-stream" key={video.id}>
          <h3>{video.direction} {roleLabels[video.role ?? ''] ?? 'video'}</h3>
          <dl className="stats-metrics">
            {video.capture && <div><dt>Capture</dt><dd>
              {video.capture.width && video.capture.height ? `${video.capture.width} × ${video.capture.height}` : unavailable}
              {video.capture.fps === undefined ? '' : ` · ${video.capture.fps.toFixed(1)} fps`}
            </dd></div>}
            <div><dt>Resolution</dt><dd>{video.width && video.height ? `${video.width} × ${video.height}` : unavailable}</dd></div>
            <div><dt>FPS</dt><dd>{video.fps?.toFixed(1) ?? unavailable}</dd></div>
            <div><dt>Bitrate</dt><dd>{video.mbps === undefined ? unavailable : `${video.mbps.toFixed(2)} Mbps`}</dd></div>
            <div><dt>Codec</dt><dd>{video.codec?.replace(/^video\//i, '') ?? unavailable}</dd></div>
            {video.direction === 'Sent' && <div><dt>Encoder</dt><dd>{video.encoder || unavailable}</dd></div>}
            {video.limitation && <div><dt>Limit</dt><dd>{video.limitation === 'cpu' ? 'CPU' : 'Bandwidth'}</dd></div>}
          </dl>
        </div>)}
      </section>
    })}
  </details>
}
