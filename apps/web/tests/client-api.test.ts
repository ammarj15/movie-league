/**
 * The browser's side of every write. Thin, but it is the only place a route's wording
 * and reason code are turned into something the UI can act on, and it had no coverage.
 */

import { describe, expect, it, vi, afterEach } from 'vitest'
import { ApiError, del, post, send } from '@/lib/client/api'

const respond = (status: number, body: unknown) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(body === undefined ? null : JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    ),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('send', () => {
  it('returns the parsed body on success', async () => {
    respond(200, { league: { id: 'abc' } })
    expect(await post('/api/x', {})).toEqual({ league: { id: 'abc' } })
  })

  it('carries the route own message and reason code', async () => {
    respond(409, { error: 'season_underway', message: 'The roster is locked.' })

    const caught = await post('/api/x', {}).catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(ApiError)
    expect(caught).toMatchObject({
      message: 'The roster is locked.',
      status: 409,
      reason: 'season_underway',
    })
  })

  it('falls back to a message when a route sends none', async () => {
    respond(403, { error: 'forbidden' })

    const caught = (await post('/api/x', {}).catch((e: unknown) => e)) as ApiError

    expect(caught.message).toBe('Only the commissioner can do that.')
    expect(caught.reason).toBe('forbidden')
  })

  it('does not choke on an error response that is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('<html>502</html>', { status: 502 }))),
    )

    const caught = (await post('/api/x', {}).catch((e: unknown) => e)) as ApiError

    expect(caught).toBeInstanceOf(ApiError)
    expect(caught.message).toBe('Something went wrong.')
    expect(caught.reason).toBeNull()
  })

  it('keeps whatever else a refusal carried, for the refusals that are questions', async () => {
    // The overlap warning is the one. It is a click-through, so the dialog has to be
    // able to say what it is warning about -- a reason code alone cannot.
    respond(409, {
      error: 'overlap_warning',
      message: 'another film in this round is also by Michael Mann',
      overlaps: [{ kind: 'director', value: 'Michael Mann' }],
    })

    const caught = (await post('/api/x', {}).catch((e: unknown) => e)) as ApiError

    expect(caught.reason).toBe('overlap_warning')
    expect(caught.details.overlaps).toEqual([{ kind: 'director', value: 'Michael Mann' }])
  })

  it('leaves details empty when a refusal carried nothing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('<html>502</html>', { status: 502 }))),
    )

    const caught = (await post('/api/x', {}).catch((e: unknown) => e)) as ApiError
    expect(caught.details).toEqual({})
  })

  it('sends no body, and no content-type, when there is nothing to send', async () => {
    respond(200, { deleted: true })

    await del('/api/leagues/1/members/me')

    const [, init] = vi.mocked(fetch).mock.calls[0]!
    expect(init).toMatchObject({ method: 'DELETE' })
    expect(init).not.toHaveProperty('body')
    expect(init).not.toHaveProperty('headers')
  })

  it('sends a JSON body when there is one', async () => {
    respond(200, {})

    await send('/api/x', 'DELETE', { successorId: 'abc' })

    const [, init] = vi.mocked(fetch).mock.calls[0]!
    expect(init).toMatchObject({
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ successorId: 'abc' }),
    })
  })
})
