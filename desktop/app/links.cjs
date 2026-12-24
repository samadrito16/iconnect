function roomFromLink(value) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'iconnect:' || url.host !== 'join' || (url.pathname && url.pathname !== '/') ||
        url.username || url.password || url.hash || url.searchParams.size !== 1) return undefined
    const room = url.searchParams.get('room')
    return room && /^[a-f0-9]{32}$/.test(room) ? room : undefined
  } catch {
    return undefined
  }
}

module.exports = { roomFromLink }
