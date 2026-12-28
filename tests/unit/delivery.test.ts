import { afterEach, expect, it, vi } from 'vitest'
import { RoomDelivery } from '../../src/call/delivery'

afterEach(() => vi.useRealTimers())

it('requires receipts, retries only missing recipients and offers manual retry after partial delivery', async () => {
  vi.useFakeTimers()
  const statuses = vi.fn()
  const delivery = new RoomDelivery(statuses)
  const send = vi.fn<(recipients: readonly string[]) => Promise<boolean>>().mockResolvedValue(true)
  delivery.enqueue('chat', ['alex', 'bryn'], send)
  expect(statuses.mock.lastCall?.[1]).toMatchObject({ state: 'sending', received: 0, total: 2 })
  delivery.acknowledge('chat', 'late-joiner')
  delivery.acknowledge('chat', 'alex')
  delivery.acknowledge('chat', 'alex')
  await vi.advanceTimersByTimeAsync(18_001)
  expect(send.mock.calls.map(call => call[0])).toEqual([['alex', 'bryn'], ['bryn'], ['bryn']])
  expect(statuses.mock.lastCall?.[1]).toMatchObject({ state: 'partial', received: 1, retryable: true })
  delivery.retry('chat')
  expect(send.mock.calls.at(-1)?.[0]).toEqual(['bryn'])
  delivery.acknowledge('chat', 'bryn')
  expect(statuses.mock.lastCall?.[1]).toMatchObject({ state: 'delivered', received: 2, retryable: false })
  await vi.advanceTimersByTimeAsync(300_000)
  expect(send).toHaveBeenCalledTimes(4)
})

it('runs one file upload at a time, bounds the queue and cancels on departure or expiration', async () => {
  vi.useFakeTimers()
  const status = vi.fn()
  const delivery = new RoomDelivery(status)
  const started: AbortSignal[] = []
  const send = vi.fn(async (_recipients, progress, signal: AbortSignal) => {
    progress(50)
    started.push(signal)
    return new Promise<boolean>(resolve => signal.addEventListener('abort', () => resolve(false), { once: true }))
  })
  const fileBytes = 10 * 1024 * 1024
  for (const id of ['file-1', 'file-2', 'file-3', 'file-4']) delivery.enqueue(id, ['alex'], send, fileBytes)
  expect(send).toHaveBeenCalledTimes(1)
  expect(delivery.hasRoom(fileBytes)).toBe(false)
  expect(status).toHaveBeenCalledWith('file-1', expect.objectContaining({ state: 'sending', progress: 50 }))
  delivery.setMembers(new Set(['late-joiner']))
  expect(started[0].aborted).toBe(true)
  expect(status).toHaveBeenCalledWith('file-2', expect.objectContaining({ state: 'failed', retryable: false }))
  await vi.advanceTimersByTimeAsync(1)
  delivery.enqueue('expires', ['alex'], send, fileBytes)
  expect(send).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(started[1].aborted).toBe(true)
  expect(status.mock.lastCall).toEqual(['expires', expect.objectContaining({ state: 'failed', retryable: false })])
})

it('treats a message with zero recipients as undelivered', () => {
  const status = vi.fn()
  const delivery = new RoomDelivery(status)
  const send = vi.fn(async () => true)
  delivery.enqueue('alone', [], send)
  expect(send).not.toHaveBeenCalled()
  expect(status).toHaveBeenCalledWith('alone', expect.objectContaining({ state: 'failed', total: 0 }))
})

it('flushes queued messages immediately when delivery becomes ready without waiting for backoff', async () => {
  vi.useFakeTimers()
  const status = vi.fn()
  const delivery = new RoomDelivery(status)
  let ready = false
  const send = vi.fn(async () => ready)
  delivery.enqueue('early', ['alex'], send)
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledTimes(1)
  ready = true
  delivery.flush()
  await vi.advanceTimersByTimeAsync(0)
  expect(send).toHaveBeenCalledTimes(2)
  delivery.acknowledge('early', 'alex')
  expect(status.mock.lastCall?.[1]).toMatchObject({ state: 'delivered', received: 1 })
})
