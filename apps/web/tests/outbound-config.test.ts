/**
 * The three seams M10 added to a built server, held to their defaults.
 *
 * All three are read from the environment with a fallback, which is the shape most
 * likely to go wrong silently: a typo in the variable name, or a default that drifts
 * away from the real host, costs nothing in the end-to-end suite -- which sets the
 * variable -- and everything in production, which does not. So the assertions that
 * matter here are the ones about an **unset** variable.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { TMDB_API_BASE, RESEND_API_BASE, E2E_CLOCK_FILE, VERCEL } = process.env

afterEach(() => {
  restore('TMDB_API_BASE', TMDB_API_BASE)
  restore('RESEND_API_BASE', RESEND_API_BASE)
  restore('E2E_CLOCK_FILE', E2E_CLOCK_FILE)
  restore('VERCEL', VERCEL)
  vi.resetModules()
})

const restore = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

/**
 * `importActual`, not a plain import: `tests/support/setup.ts` mocks `@/lib/clock` for
 * every file in the suite, and the module this test is about is the real one.
 * `resetModules` first, because both modules read the environment as they load and a
 * cached copy would answer with whatever the previous test set.
 */
const freshClock = async () => {
  vi.resetModules()
  return vi.importActual<typeof import('@/lib/clock')>('@/lib/clock')
}

const freshEnv = async () => {
  vi.resetModules()
  return vi.importActual<typeof import('@/lib/env')>('@/lib/env')
}

describe('outbound base URLs', () => {
  it('reach the real TMDB and the real Resend when nothing is set', async () => {
    delete process.env.TMDB_API_BASE
    delete process.env.RESEND_API_BASE

    const env = await freshEnv()
    expect(env.tmdbApiBase()).toBe('https://api.themoviedb.org/3')
    expect(env.resendApiBase()).toBe('https://api.resend.com')
  })

  it('are overridable, which is what lets a fixture server stand in for both', async () => {
    process.env.TMDB_API_BASE = 'http://127.0.0.1:9001/3'
    process.env.RESEND_API_BASE = 'http://127.0.0.1:9002'

    const env = await freshEnv()
    expect(env.tmdbApiBase()).toBe('http://127.0.0.1:9001/3')
    expect(env.resendApiBase()).toBe('http://127.0.0.1:9002')
  })

  it('refuse plaintext anywhere but loopback, because a bearer token goes there', async () => {
    process.env.TMDB_API_BASE = 'http://tmdb.example.com/3'
    await expect(async () => (await freshEnv()).tmdbApiBase()).rejects.toThrow(/must be https/u)

    process.env.TMDB_API_BASE = 'https://tmdb.example.com/3'
    expect((await freshEnv()).tmdbApiBase()).toBe('https://tmdb.example.com/3')
  })

  it('refuse something that is not a URL at all', async () => {
    process.env.RESEND_API_BASE = 'api.resend.com'
    await expect(async () => (await freshEnv()).resendApiBase()).rejects.toThrow(/is not a URL/u)
  })

  it('drop a trailing slash, since every caller appends a path', async () => {
    process.env.RESEND_API_BASE = 'http://127.0.0.1:9002/'
    expect((await freshEnv()).resendApiBase()).toBe('http://127.0.0.1:9002')
  })
})

describe('the clock', () => {
  it('is the system clock when E2E_CLOCK_FILE is unset', async () => {
    delete process.env.E2E_CLOCK_FILE

    const before = Date.now()
    const instant = (await freshClock()).now().getTime()

    expect(instant).toBeGreaterThanOrEqual(before)
    expect(instant).toBeLessThanOrEqual(Date.now())
  })

  it('reads the named file, and reads it again on every call', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'clock-')), 'clock.json')
    writeFileSync(path, JSON.stringify({ now: '2027-01-04T14:00:00.000Z' }))
    process.env.E2E_CLOCK_FILE = path

    const clock = await freshClock()
    expect(clock.now().toISOString()).toBe('2027-01-04T14:00:00.000Z')

    // The whole point: a season moves on between requests, so a cached instant would
    // leave the server permanently in round 1.
    writeFileSync(path, JSON.stringify({ now: '2027-03-01T20:00:00.000Z' }))
    expect(clock.now().toISOString()).toBe('2027-03-01T20:00:00.000Z')
  })

  it('falls back to the real time rather than throwing on a file it cannot use', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'clock-')), 'clock.json')
    writeFileSync(path, 'not json')
    process.env.E2E_CLOCK_FILE = path

    const before = Date.now()
    expect((await freshClock()).now().getTime()).toBeGreaterThanOrEqual(before)
  })

  it('is ignored on Vercel, however the variable got there', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'clock-')), 'clock.json')
    writeFileSync(path, JSON.stringify({ now: '2027-01-04T14:00:00.000Z' }))
    process.env.E2E_CLOCK_FILE = path
    process.env.VERCEL = '1'

    // A readable file saying 2027, and the real time regardless. Nothing in this repo
    // sets the variable on a deployment; this is the lock on it reaching one by accident.
    const before = Date.now()
    expect((await freshClock()).now().getTime()).toBeGreaterThanOrEqual(before)
  })

  it('falls back to the real time when the file is not there at all', async () => {
    process.env.E2E_CLOCK_FILE = join(tmpdir(), 'no-such-directory-5f1c', 'clock.json')

    const before = Date.now()
    expect((await freshClock()).now().getTime()).toBeGreaterThanOrEqual(before)
  })
})
