import type { PeerView } from '../webrtc/peer'
import type { ConnectionStats as MediaConnectionStats } from '../webrtc/stats'

const roleLabels: Record<string, string> = { camera: 'camera', screen: 'screen' }
const unavailable = '—'

export function ConnectionStats({ members, peers, localStats, retry }: {
  members: { uid: string; name: string }[]; peers: Record<string, PeerView>; localStats: MediaConnectionStats
  retry: (uid: string) => void
}) {
  return <section className="connection-stats" aria-label="Connection stats" tabIndex={0}>
    {members.length === 0 && <p>Waiting for a peer.</p>}
    {localStats.video.length > 0 && <section className="stats-peer" aria-label="Local outbound media">
      <h2>Local upload</h2>
      <dl className="stats-metrics">
        <div><dt>Route</dt><dd>{localStats.route ?? unavailable}</dd></div>
        {localStats.relayTransport && <div><dt>TURN transport</dt><dd>{localStats.relayTransport}</dd></div>}
        <div><dt>RTT</dt><dd>{localStats.rtt === undefined ? unavailable : `${Math.round(localStats.rtt)} ms`}</dd></div>
        <div><dt>Local upload estimate</dt><dd>{localStats.availableMbps === undefined ? unavailable : `${localStats.availableMbps.toFixed(2)} Mbps`}</dd></div>
      </dl>
      {localStats.video.map((video, index) => {
        const role = (video as { role?: string }).role
        return <div className="stats-stream" key={video.id || index}>
          <h3>{roleLabels[role ?? ''] ?? 'video'} upload</h3>
          <dl className="stats-metrics">
            {video.capture && <div><dt>Capture</dt><dd>{video.capture.width && video.capture.height ? `${video.capture.width} × ${video.capture.height}` : unavailable}{video.capture.fps === undefined ? '' : ` · ${video.capture.fps.toFixed(1)} fps`}</dd></div>}
            <div><dt>Resolution</dt><dd>{video.width && video.height ? `${video.width} × ${video.height}` : unavailable}</dd></div>
            <div><dt>FPS</dt><dd>{video.fps?.toFixed(1) ?? unavailable}</dd></div>
            <div><dt>Bitrate</dt><dd>{video.mbps === undefined ? unavailable : `${video.mbps.toFixed(2)} Mbps`}</dd></div>
            <div><dt>Codec</dt><dd>{video.codec?.replace(/^video\//i, '') ?? unavailable}</dd></div>
            <div><dt>Encoder</dt><dd>{video.encoder || unavailable}</dd></div>
            {video.sendSettings && <div><dt>Sender target</dt><dd>{video.sendSettings.maxFps ?? unavailable} fps · {video.sendSettings.maxMbps ?? unavailable} Mbps{video.sendSettings.scale !== undefined ? ` · ${video.sendSettings.scale.toFixed(2)}×` : ''}</dd></div>}
            {video.limitation && <div><dt>Limit</dt><dd>{video.limitation === 'cpu' ? 'CPU' : 'Bandwidth'}</dd></div>}
          </dl>
        </div>
      })}
    </section>}
    {members.map(({ uid, name }) => {
      const peer = peers[uid]
      const stats = peer?.stats
      const slowRelay = stats?.route === 'Relay' &&
        ((stats.rtt !== undefined && stats.rtt > 350) || (stats.availableMbps !== undefined && stats.availableMbps < 1))
      return <section key={uid} className="stats-peer" aria-label={`Connection to ${name}`}>
        <h2>{name}</h2>
        <dl className="stats-metrics">
          <div><dt>Route</dt><dd>{peer?.transport === 'sfu'
            ? `Cloudflare SFU${stats?.route ? ` · ${stats.route}` : ''}` : stats?.route ?? unavailable}</dd></div>
          {stats?.relayTransport && <div><dt>TURN transport</dt><dd>{stats.relayTransport}</dd></div>}
          <div><dt>RTT</dt><dd>{stats?.rtt === undefined ? unavailable : `${Math.round(stats.rtt)} ms`}</dd></div>
          <div><dt>Local upload estimate</dt><dd>{stats?.availableMbps === undefined ? unavailable : `${stats.availableMbps.toFixed(2)} Mbps`}</dd></div>
        </dl>
        {slowRelay && <div className="stats-advice">
          <p>The browser reports high relay latency or low available bandwidth. Try another network or retry the connection.</p>
          <button type="button" onClick={() => retry(uid)}>Retry connection</button>
        </div>}
        {peer?.screenFpsCap && <p>Screen text mode is targeting up to {peer.screenFpsCap} fps while bandwidth is limited.</p>}
        {!stats?.video.length && <p>Waiting for video stats.</p>}
        {stats?.video.map(video => <div className="stats-stream" key={video.id}>
          <h3>{video.direction} {roleLabels[video.role ?? ''] ?? 'video'}{peer?.transport === 'sfu' && video.direction === 'Sent' ? ' to SFU' : ''}</h3>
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
            {video.sendSettings && <div><dt>Sender target</dt><dd>{video.sendSettings.maxFps ?? unavailable} fps · {video.sendSettings.maxMbps ?? unavailable} Mbps{video.sendSettings.scale !== undefined ? ` · ${video.sendSettings.scale.toFixed(2)}×` : ''}</dd></div>}
            {video.limitation && <div><dt>Limit</dt><dd>{video.limitation === 'cpu' ? 'CPU' : 'Bandwidth'}</dd></div>}
          </dl>
        </div>)}
      </section>
    })}
  </section>
}
