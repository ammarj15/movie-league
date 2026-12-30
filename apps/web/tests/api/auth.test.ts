import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asUser, jsonRequest, read, state } from '../support/state'
import { createTestDb, type TestDb } from '@movie-league/db/testing'
import { getProfile, profiles } from '@movie-league/db'
import { displayNameMaxLength, validateDisplayName } from '@movie-league/core'

import { POST as sendCode } from '@/app/api/auth/code/route'
import { POST as verifyCode } from '@/app/api/auth/verify/route'
import { GET as readMe, PATCH as updateMe } from '@/app/api/me/route'
import { POST as signOut } from '@/app/api/auth/sign-out/route'

let harness: TestDb

const ada = '00000000-0000-4000-8000-000000000001'

beforeEach(async () => {
  harness = await createTestDb()
  state.db = harness.db
  state.auth.signInWithOtp = { data: {}, error: null }
  state.auth.verifyOtp = {
    data: { user: { id: ada, email: 'ada@example.com' } },
    error: null,
  }
  state.auth.signOutCalls = []
  asUser(null)
})

afterEach(async () => {
  await harness.close()
})

describe('POST /api/auth/code', () => {
  it('accepts an email address', async () => {
    const response = await read(await sendCode(jsonRequest({ email: 'ada@example.com' })))

    expect(response.status).toBe(200)
  })

  it.each(['', '   ', 'not-an-email', 'ada@', '@example.com'])(
    'rejects %j with 400',
    async (email) => {
      expect((await read(await sendCode(jsonRequest({ email })))).status).toBe(400)
    },
  )

  it('answers the same way whether or not the address has an account', async () => {
    // Differing responses would turn sign-in into a membership oracle for any email
    // address someone cares to try.
    const known = await read(await sendCode(jsonRequest({ email: 'ada@example.com' })))

    state.auth.signInWithOtp = { data: {}, error: { message: 'User not found' } }
    const unknown = await read(await sendCode(jsonRequest({ email: 'nobody@example.com' })))

    expect(unknown.status).toBe(known.status)
    expect(unknown.raw).toBe(known.raw)
  })
})

describe('POST /api/auth/verify', () => {
  it('creates the profile on a first successful sign-in', async () => {
    const response = await read(
      await verifyCode(jsonRequest({ email: 'ada@example.com', token: '123456' })),
    )

    expect(response.status).toBe(200)
    expect(await getProfile(harness.db, ada)).toMatchObject({ id: ada })
  })

  it('sanitises the fallback name rather than storing the raw local part', async () => {
    // Nothing server-side forces the name step to be completed, so whatever lands here
    // is what the whole league sees on the roster. A quoted local part can be 64
    // characters and can legally carry control characters.
    state.auth.verifyOtp = {
      data: { user: { id: ada, email: `${'x'.repeat(64)}@example.com` }, session: {} },
      error: null,
    }

    await verifyCode(jsonRequest({ email: `${'x'.repeat(64)}@example.com`, token: '123456' }))

    const profile = await getProfile(harness.db, ada)
    expect([...(profile?.displayName ?? '')].length).toBeLessThanOrEqual(displayNameMaxLength)
    expect(() => validateDisplayName(profile?.displayName ?? '')).not.toThrow()
  })

  it('tells the caller the profile still needs a display name', async () => {
    const response = await read(
      await verifyCode(jsonRequest({ email: 'ada@example.com', token: '123456' })),
    )

    expect(response.body).toMatchObject({ needsDisplayName: true })
  })

  it('does not overwrite a display name the member already chose', async () => {
    await harness.db.insert(profiles).values({ id: ada, displayName: 'Ada Lovelace' })

    const response = await read(
      await verifyCode(jsonRequest({ email: 'ada@example.com', token: '123456' })),
    )

    expect(await getProfile(harness.db, ada)).toMatchObject({ displayName: 'Ada Lovelace' })
    expect(response.body).toMatchObject({ needsDisplayName: false })
  })

  it('stops asking for a name once one exists, even if it equals the fallback', async () => {
    // The bug a string comparison would have: ada@example.com choosing "ada" would be
    // sent back to the name step on every sign-in for the rest of the season.
    await harness.db.insert(profiles).values({ id: ada, displayName: 'ada' })

    const response = await read(
      await verifyCode(jsonRequest({ email: 'ada@example.com', token: '123456' })),
    )

    expect(response.body).toMatchObject({ needsDisplayName: false })
  })

  it('verifies a first-ever sign-in, whose token is a signup token', async () => {
    // signInWithOtp on a new address also creates the account, so Supabase issues a
    // SIGNUP token and rejects type: 'email'. Hardcoding 'email' broke every member's
    // first sign-in -- found against the live project, not here, because the mock used
    // to ignore the type argument entirely.
    const seen: string[] = []
    state.auth.verifyOtp = ({ type }: { type: string }) => {
      seen.push(type)
      return type === 'signup'
        ? { data: { user: { id: ada, email: 'ada@example.com' } }, error: null }
        : { data: { user: null }, error: { message: 'Token has expired or is invalid' } }
    }

    const response = await read(
      await verifyCode(jsonRequest({ email: 'ada@example.com', token: '123456' })),
    )

    expect(response.status).toBe(200)
    expect(seen).toContain('signup')
    expect(await getProfile(harness.db, ada)).toMatchObject({ id: ada })
  })

  it('verifies a returning member without reaching for the signup type', async () => {
    const seen: string[] = []
    state.auth.verifyOtp = ({ type }: { type: string }) => {
      seen.push(type)
      return type === 'email'
        ? { data: { user: { id: ada, email: 'ada@example.com' } }, error: null }
        : { data: { user: null }, error: { message: 'wrong type' } }
    }

    const response = await read(
      await verifyCode(jsonRequest({ email: 'ada@example.com', token: '123456' })),
    )

    expect(response.status).toBe(200)
    expect(seen).toEqual(['email'])
  })

  it('rejects a code that fails under both token types', async () => {
    state.auth.verifyOtp = () => ({
      data: { user: null },
      error: { message: 'Token has expired or is invalid' },
    })

    const response = await read(
      await verifyCode(jsonRequest({ email: 'ada@example.com', token: '000000' })),
    )

    expect(response.status).toBe(401)
    expect(await harness.db.select().from(profiles)).toHaveLength(0)
  })

  it('rejects a wrong code with 401 and writes no profile', async () => {
    state.auth.verifyOtp = { data: { user: null }, error: { message: 'Token has expired' } }

    const response = await read(
      await verifyCode(jsonRequest({ email: 'ada@example.com', token: '000000' })),
    )

    expect(response.status).toBe(401)
    expect(await harness.db.select().from(profiles)).toHaveLength(0)
  })

  it.each([
    ['a missing token', { email: 'ada@example.com' }],
    ['a token below the minimum length', { email: 'ada@example.com', token: '12345' }],
    ['a token above the maximum length', { email: 'ada@example.com', token: '12345678901' }],
    ['a non-numeric token', { email: 'ada@example.com', token: 'abcdef' }],
    ['a token with spaces', { email: 'ada@example.com', token: '123 456' }],
    ['a missing email', { token: '123456' }],
  ])('rejects %s with 400', async (_label, body) => {
    expect((await read(await verifyCode(jsonRequest(body)))).status).toBe(400)
  })

  it.each([6, 7, 8, 9, 10])(
    'accepts a %i-digit code, as Supabase can be configured',
    async (length) => {
      // Supabase lets a project pick any length in this range, in a dashboard setting the
      // code cannot see. Hardcoding 6 made a project configured for 8 unable to sign in at
      // all: the API rejected every real code before Supabase ever saw it.
      const response = await read(
        await verifyCode(jsonRequest({ email: 'ada@example.com', token: '1'.repeat(length) })),
      )

      expect(response.status).toBe(200)
    },
  )
})

describe('GET /api/me', () => {
  it('answers with the caller’s own id and display name', async () => {
    await harness.db.insert(profiles).values({ id: ada, displayName: 'Ada' })
    asUser(ada)

    const { status, body } = await read(await readMe())
    expect(status).toBe(200)
    expect(body).toEqual({ userId: ada, displayName: 'Ada' })
  })

  it('carries nothing but those two fields', async () => {
    // The header menu is a client component and this is how it learns whose it is, so
    // whatever this returns is in a browser. An email address or a league list would
    // be a widening nobody asked for.
    await harness.db.insert(profiles).values({ id: ada, displayName: 'Ada' })
    asUser(ada)

    const { body } = await read(await readMe())
    expect(Object.keys(body as object).sort()).toEqual(['displayName', 'userId'])
  })

  it('refuses a caller with no session', async () => {
    asUser(null)
    expect((await read(await readMe())).status).toBe(401)
  })
})

describe('POST /api/auth/sign-out', () => {
  it('ends the session locally, not on every device the member owns', async () => {
    // Supabase's default scope is 'global', which revokes every refresh token the
    // user holds. Nobody pressing a "Sign out" button in one tab is asking to be
    // signed out of their phone, and doing it to them quietly is not how this app
    // would offer that if it ever did.
    asUser(ada)
    const response = await read(await signOut())

    expect(response.status).toBe(200)
    expect(state.auth.signOutCalls).toEqual(['local'])
  })

  it('answers 200 for a caller who was never signed in', async () => {
    // "You are signed out" is true either way, and a client that has already lost its
    // cookies should not be handed an error for asking to lose them. A 401 here would
    // also hand an unauthenticated caller a working session oracle.
    asUser(null)
    const response = await read(await signOut())

    expect(response.status).toBe(200)
    expect(state.auth.signOutCalls).toEqual(['local'])
  })
})

describe('PATCH /api/me', () => {
  beforeEach(async () => {
    await harness.db.insert(profiles).values({ id: ada, displayName: 'ada' })
    asUser(ada)
  })

  it('sets the display name', async () => {
    const response = await read(
      await updateMe(jsonRequest({ displayName: 'Ada Lovelace' }, 'PATCH')),
    )

    expect(response.status).toBe(200)
    expect(await getProfile(harness.db, ada)).toMatchObject({ displayName: 'Ada Lovelace' })
  })

  it('trims and collapses whitespace', async () => {
    await updateMe(jsonRequest({ displayName: '  Ada   Lovelace  ' }, 'PATCH'))

    expect(await getProfile(harness.db, ada)).toMatchObject({ displayName: 'Ada Lovelace' })
  })

  it.each([
    ['an empty name', { displayName: '   ' }],
    ['a missing name', {}],
    ['an over-long name', { displayName: 'x'.repeat(displayNameMaxLength + 1) }],
    ['a name with control characters', { displayName: 'Ada\u0007Lovelace' }],
  ])('rejects %s with 400', async (_label, body) => {
    expect((await read(await updateMe(jsonRequest(body, 'PATCH')))).status).toBe(400)
    expect(await getProfile(harness.db, ada)).toMatchObject({ displayName: 'ada' })
  })

  it('rejects a signed-out caller with 401', async () => {
    asUser(null)

    expect(
      (await read(await updateMe(jsonRequest({ displayName: 'Nobody' }, 'PATCH')))).status,
    ).toBe(401)
  })
})
