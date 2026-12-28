import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { get, goOffline, onDisconnect, ref, remove, set, update } from 'firebase/database'

let env: RulesTestEnvironment
const room = 'rooms/' + 'a'.repeat(32)
const member = (uid: string) => ({ uid, name: uid, camera: true, mic: true, mediaTransport: 'sfu' })
const db = (uid: string) => env.authenticatedContext(uid).database()
const signal = { kind: 'candidate', generation: 'b'.repeat(32), body: '{"candidate":"sample"}' }
const message = room + '/signals/alex/bryn/' + 's'.repeat(20)

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-iconnect',
    database: { rules: readFileSync('database.rules.json', 'utf8') },
  })
})
beforeEach(() => env.clearDatabase())
afterAll(() => env?.cleanup())

it('keeps rooms unlisted and requires authentication even with a link', async () => {
  await assertFails(get(ref(db('alex'), 'rooms')))
  await assertFails(get(ref(env.unauthenticatedContext().database(), `${room}/seats`)))
  await assertSucceeds(get(ref(db('alex'), `${room}/seats`)))
})

it('does not allow team-code enumeration through Firebase', async () => {
  await assertFails(get(ref(db('alex'), 'teamCodes/0042')))
  await assertFails(set(ref(db('alex'), 'teamCodes/0042'), { room: 'a'.repeat(32), uid: 'alex' }))
  await assertFails(get(ref(env.unauthenticatedContext().database(), 'teamCodes/0042')))
})

it('accepts up to 12 different seat owners even under contention', async () => {
  const occupants = ['alex', 'bryn', 'casey', 'dana', 'eli', 'faye', 'gus', 'hana', 'ivan', 'jude', 'kai']
  await Promise.all(occupants.map((uid, index) => set(ref(db(uid), `${room}/seats/${index + 1}`), member(uid))))
  const claims = await Promise.allSettled(['dev', 'em'].map(uid => set(ref(db(uid), `${room}/seats/12`), member(uid))))
  expect(claims.filter(claim => claim.status === 'fulfilled')).toHaveLength(1)
  await assertFails(set(ref(db('ezra'), `${room}/seats/13`), member('ezra')))
  await assertFails(set(ref(db('ezra'), `${room}/seats/1`), member('ezra')))
  await assertFails(remove(ref(db('ezra'), `${room}/seats/12`)))
  await assertSucceeds(update(ref(db('alex'), `${room}/seats/1`), { mic: false }))
})

it('blocks UID spoofing, duplicate seats and unexpected fields', async () => {
  const alex = db('alex')
  await assertFails(set(ref(alex, `${room}/seats/1`), member('bryn')))
  await assertFails(update(ref(alex, `${room}/seats`), { 1: member('alex'), 2: member('alex') }))
  await assertSucceeds(set(ref(alex, `${room}/seats/1`), member('alex')))
  await assertFails(set(ref(alex, `${room}/seats/2`), member('alex')))
  await assertFails(update(ref(alex, `${room}/seats/1`), { unknown: true }))
})

it('assigns a single presenter and lets another member claim when the owner leaves', async () => {
  const alex = db('alex')
  const bryn = db('bryn')
  await set(ref(alex, `${room}/seats/1`), member('alex'))
  await set(ref(bryn, `${room}/seats/2`), member('bryn'))
  const first = { uid: 'alex', seat: '1', shareId: 'a'.repeat(32) }
  const second = { uid: 'bryn', seat: '2', shareId: 'c'.repeat(32) }
  await assertSucceeds(set(ref(alex, `${room}/presenter`), first))
  await assertFails(set(ref(bryn, `${room}/presenter`), second))
  await assertFails(remove(ref(bryn, `${room}/presenter`)))
  await remove(ref(alex, `${room}/seats/1`))
  await assertSucceeds(remove(ref(bryn, `${room}/presenter`)))
  await assertSucceeds(set(ref(bryn, `${room}/presenter`), second))
  await assertFails(remove(ref(alex, `${room}/presenter`)))
})

it('isolates pair messages and permits owner cleanup after leaving', async () => {
  const alex = db('alex')
  const bryn = db('bryn')
  await set(ref(alex, `${room}/seats/1`), member('alex'))
  await set(ref(bryn, `${room}/seats/2`), member('bryn'))
  await assertFails(set(ref(bryn, message), signal))
  await assertFails(set(ref(alex, message), { ...signal, body: 'x'.repeat(2001) }))
  await assertSucceeds(set(ref(alex, message), signal))
  await assertFails(get(ref(db('casey'), `${room}/signals/alex/bryn`)))
  await assertFails(get(ref(bryn, `${room}/signals`)))
  await assertSucceeds(get(ref(bryn, `${room}/signals/alex/bryn`)))
  await assertFails(set(ref(alex, message), signal))
  await assertSucceeds(remove(ref(bryn, message)))
  await assertSucceeds(set(ref(alex, message), signal))
  await remove(ref(alex, `${room}/seats/1`))
  await assertSucceeds(remove(ref(alex, `${room}/signals/alex`)))
})

it('allows prearming disconnect cleanup for a vacant seat', async () => {
  const seat = ref(db('alex'), `${room}/seats/1`)
  await assertSucceeds(onDisconnect(seat).remove())
  await assertSucceeds(onDisconnect(seat).cancel())
})

it('releases presence and presentation when a connection goes offline', async () => {
  const alex = db('alex')
  const bryn = db('bryn')
  const seat = ref(alex, `${room}/seats/1`)
  const presentation = ref(alex, `${room}/presenter`)
  await onDisconnect(seat).remove()
  await onDisconnect(presentation).remove()
  await set(seat, member('alex'))
  await set(presentation, { uid: 'alex', seat: '1', shareId: 'a'.repeat(32) })
  await set(ref(bryn, `${room}/seats/2`), member('bryn'))
  goOffline(alex)
  await expect.poll(async () => (await get(ref(bryn, `${room}/seats/1`))).exists()).toBe(false)
  await expect.poll(async () => (await get(ref(bryn, `${room}/presenter`))).exists()).toBe(false)
})

it('requires SFU seats in every room without provisioning and lets legacy seats drain', async () => {
  const alex = db('alex')
  const seat = ref(alex, `${room}/seats/1`)
  await assertFails(set(seat, { uid: 'alex', name: 'alex', camera: true, mic: true }))
  await assertFails(set(ref(alex, `${room}/mediaTransport`), 'sfu'))
  await assertSucceeds(set(seat, member('alex')))
  await assertFails(update(seat, { mediaTransport: null }))
  await assertFails(update(seat, { mediaTransport: 'mesh' }))
  await assertSucceeds(update(seat, { mic: false }))
  await assertSucceeds(remove(seat))

  await env.withSecurityRulesDisabled(context => set(ref(context.database(), `${room}/seats/1`), {
    uid: 'alex', name: 'alex', camera: true, mic: true,
  }))
  await assertSucceeds(update(seat, { mic: false }))
  await assertFails(set(ref(db('bryn'), `${room}/seats/2`), member('bryn')))
  await assertFails(set(ref(db('bryn'), `${room}/seats/2`), { uid: 'bryn', name: 'bryn', camera: true, mic: true }))
  await assertSucceeds(remove(seat))
  await assertSucceeds(set(ref(db('bryn'), `${room}/seats/2`), member('bryn')))
})
