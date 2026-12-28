export type DeliveryStatus = {
  state: 'sending' | 'delivered' | 'partial' | 'failed'
  received: number
  total: number
  progress?: number
  retryable: boolean
}

type Send = (
  recipients: readonly string[], progress: (percent: number) => void, signal: AbortSignal,
) => Promise<boolean>

type Job = {
  id: string
  recipients: Set<string>
  attempted: Set<string>
  received: Set<string>
  departed: Set<string>
  fileBytes?: number
  send: Send
  attempts: number
  retryAt: number
  expiresAt: number
  progress?: number
  controller?: AbortController
}

const retryWindowMs = 5 * 60_000
const maxAttempts = 3
const maxFiles = 10
const maxQueuedFileBytes = 30 * 1024 * 1024
const maxTexts = 20

export class RoomDelivery {
  private jobs = new Map<string, Job>()
  private timer?: ReturnType<typeof setTimeout>
  private sendingFile = false

  constructor(private update: (id: string, status: DeliveryStatus) => void) {}

  hasRoom(fileBytes?: number) {
    const queued = [...this.jobs.values()].filter(job => (job.fileBytes === undefined) === (fileBytes === undefined))
    if (fileBytes === undefined) return queued.length < maxTexts
    return queued.length < maxFiles &&
      queued.reduce((sum, job) => sum + (job.fileBytes ?? 0), fileBytes) <= maxQueuedFileBytes
  }

  enqueue(id: string, recipients: readonly string[], send: Send, fileBytes?: number) {
    const now = Date.now()
    if (!this.hasRoom(fileBytes) || this.jobs.has(id)) return
    const job = {
      id, recipients: new Set(recipients), attempted: new Set<string>(), received: new Set<string>(),
      departed: new Set<string>(), send, fileBytes, attempts: 0, retryAt: now, expiresAt: now + retryWindowMs,
      progress: fileBytes === undefined ? undefined : 0,
    }
    this.jobs.set(id, job)
    this.pump()
  }

  acknowledge(id: string, uid: string) {
    const job = this.jobs.get(id)
    if (!job?.attempted.has(uid) || job.departed.has(uid) || job.received.has(uid)) return
    job.received.add(uid)
    if (job.received.size === job.recipients.size) this.finish(job)
    else this.report(job)
    this.pump()
  }

  setMembers(members: ReadonlySet<string>) {
    for (const job of this.jobs.values()) {
      for (const uid of job.recipients) if (!members.has(uid)) job.departed.add(uid)
      if (!this.missing(job).length) this.finish(job)
      else this.report(job)
    }
    this.pump()
  }

  retry(id: string) {
    const job = this.jobs.get(id)
    if (!job || !this.canRetry(job)) return
    job.attempts = 0
    job.retryAt = Date.now()
    this.pump()
  }

  flush() {
    const now = Date.now()
    let changed = false
    for (const job of this.jobs.values()) {
      if (!job.controller && job.attempts < maxAttempts && job.retryAt > now) {
        job.retryAt = now
        changed = true
      }
    }
    if (changed) this.pump()
  }

  remove(id: string) {
    this.jobs.get(id)?.controller?.abort()
    this.jobs.delete(id)
  }

  clear() {
    clearTimeout(this.timer)
    for (const job of this.jobs.values()) this.finish(job)
  }

  private missing(job: Job) {
    return [...job.recipients].filter(uid => !job.received.has(uid) && !job.departed.has(uid))
  }

  private canRetry(job: Job) {
    return !job.controller && job.attempts >= maxAttempts && job.retryAt <= Date.now() &&
      job.expiresAt > Date.now() && this.missing(job).length > 0
  }

  private report(job: Job, finished = false) {
    const received = job.received.size
    const total = job.recipients.size
    const retryable = !finished && this.canRetry(job)
    const state = total > 0 && total === received ? 'delivered' :
      finished || retryable ? (received ? 'partial' : 'failed') : 'sending'
    const progress = state === 'delivered' && job.fileBytes !== undefined ? 100 : job.progress
    this.update(job.id, { received, total, state, retryable, progress })
  }

  private finish(job: Job) {
    this.remove(job.id)
    this.report(job, true)
  }

  private pump() {
    clearTimeout(this.timer)
    const now = Date.now()
    let wake = Infinity
    for (const job of this.jobs.values()) {
      const recipients = this.missing(job)
      if (job.expiresAt <= now || !recipients.length) {
        this.finish(job)
        continue
      }
      wake = Math.min(wake, job.expiresAt)
      if (job.controller) continue
      if (job.retryAt > now) {
        wake = Math.min(wake, job.retryAt)
      } else if (job.attempts >= maxAttempts) {
        this.report(job)
      } else if (job.fileBytes === undefined || !this.sendingFile) {
        void this.attempt(job, recipients)
      } else {
        this.report(job)
      }
    }
    if (Number.isFinite(wake)) this.timer = setTimeout(() => this.pump(), Math.max(1, wake - Date.now()))
  }

  private async attempt(job: Job, recipients: string[]) {
    const controller = new AbortController()
    job.controller = controller
    job.attempts++
    if (job.fileBytes !== undefined) {
      job.progress = 0
      this.sendingFile = true
    }
    this.report(job)
    for (const uid of recipients) job.attempted.add(uid)
    try {
      await job.send(recipients, fraction => {
        if (controller.signal.aborted || fraction === job.progress) return
        job.progress = fraction
        this.report(job)
      }, controller.signal)
    } catch { /* A missing receipt will trigger a retry. */ }
    finally {
      if (job.fileBytes !== undefined) this.sendingFile = false
      job.controller = undefined
      job.retryAt = Date.now() + 3_000 * job.attempts
      this.pump()
    }
  }
}
