import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../testing/pglite'
import { ensureProfile, getProfile, setDisplayName } from './profiles'

let harness: TestDb

const ada = '00000000-0000-4000-8000-000000000001'
const unknown = '00000000-0000-4000-8000-0000000000ff'

beforeEach(async () => {
  harness = await createTestDb()
})

afterEach(async () => {
  await harness.close()
})

describe('ensureProfile', () => {
  it('creates the profile on first sign-in, and says so', async () => {
    const { profile, created } = await ensureProfile(harness.db, ada, 'Ada')

    expect(created).toBe(true)
    expect(profile).toMatchObject({ id: ada, displayName: 'Ada' })
    expect(await getProfile(harness.db, ada)).toMatchObject({ displayName: 'Ada' })
  })

  it('does not overwrite a name the member has since chosen', async () => {
    // Every sign-in calls this. An upsert would quietly reset the display name to
    // whatever the fallback is on each new session.
    await ensureProfile(harness.db, ada, 'ada@example.com')
    await setDisplayName(harness.db, ada, 'Ada Lovelace')

    const second = await ensureProfile(harness.db, ada, 'ada@example.com')

    expect(second.created).toBe(false)
    expect(second.profile.displayName).toBe('Ada Lovelace')
  })

  it('reports created=false even when the stored name equals the fallback', async () => {
    // The case that string comparison gets wrong: someone whose chosen name happens to
    // be their email local part must not be asked to choose again on every sign-in.
    await ensureProfile(harness.db, ada, 'ada')

    expect((await ensureProfile(harness.db, ada, 'ada')).created).toBe(false)
  })

  it('is safe to call repeatedly', async () => {
    const first = await ensureProfile(harness.db, ada, 'Ada')
    const second = await ensureProfile(harness.db, ada, 'Ada')

    expect(second.profile.createdAt).toEqual(first.profile.createdAt)
  })
})

describe('setDisplayName', () => {
  it('returns null for a user with no profile rather than creating one', async () => {
    expect(await setDisplayName(harness.db, unknown, 'Nobody')).toBeNull()
    expect(await getProfile(harness.db, unknown)).toBeNull()
  })
})
