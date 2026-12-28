/**
 * The tick, generating its own mail against a running league.
 *
 * Not on PLAN.md M10's list, and here because M9's list of what it still owed says
 * *"a tick that generates its own mail against live data, which needs three members and
 * a running season on the live project -- creating those unattended is a production
 * mutation this milestone declined to make."* This suite has three members and a running
 * season as a matter of course, and a Resend that records instead of delivering, so the
 * thing M9 could not do without touching production costs nothing here.
 *
 * What it is really for is the **idempotency**, which is the whole reason
 * `notifications` has a unique key on `(user_id, kind, subject_type, subject_id,
 * occurrence)`. A scheduler that runs every five minutes and re-sends "round 1 is open"
 * every time is not a scheduler, it is a mailbomb, and nothing short of running the
 * tick twice proves it does not.
 */

import { expect, test, type APIRequestContext } from '@playwright/test'
import { leagueMidSeason } from '../support/league'
import { readStack } from '../support/stack'

interface SentEmail {
  to: string
  from: string
  subject: string
  text: string
}

/** Everything the fixture has been asked to send, oldest first. */
const outbox = async (request: APIRequestContext): Promise<SentEmail[]> => {
  const { sent } = (await (await request.get(readStack().outboxUrl)).json()) as {
    sent: SentEmail[]
  }
  return sent
}

const tick = (request: APIRequestContext) =>
  request.post(`${readStack().baseUrl}/api/internal/tick`, {
    headers: { authorization: `Bearer ${readStack().cronSecret}` },
  })

test('the tick mails an open round once, and only once', async ({ browser, request }) => {
  // The outbox is shared by the whole run, and ticking advances every league in the
  // database -- including the ones other specs left behind. Emptying it first, and
  // filtering by address afterwards, is what keeps this spec about its own league.
  await request.delete(readStack().outboxUrl)

  const league = await leagueMidSeason(browser, 'scheduler', {
    rounds: 4,
    prompt: 'best film with a heist in it',
  })
  const addresses = league.members.map((member) => member.email)
  const mineOnly = (sent: SentEmail[]) => sent.filter((mail) => addresses.includes(mail.to))

  await test.step('a stranger cannot run it', async () => {
    // The secret is the whole of this route's authentication -- Supabase Cron is not a
    // member of anything -- so an unauthenticated tick must not write deadlines or send
    // a single message.
    expect((await request.post(`${readStack().baseUrl}/api/internal/tick`)).status()).toBe(401)
    expect(
      (
        await request.post(`${readStack().baseUrl}/api/internal/tick`, {
          headers: { authorization: 'Bearer not-the-secret' },
        })
      ).status(),
    ).toBe(401)

    expect(mineOnly(await outbox(request))).toHaveLength(0)
  })

  await test.step('with the secret, everyone is told the round is open', async () => {
    expect((await tick(request)).status()).toBe(200)

    const sent = mineOnly(await outbox(request))
    expect(sent).toHaveLength(3)
    expect(sent.map((mail) => mail.to).sort()).toEqual([...addresses].sort())

    for (const mail of sent) {
      expect(mail.from).toBe('Movie League <league@movie-league.test>')
      expect(mail.subject).toContain('Round 1')
      // Links point at this deployment, not at a hardcoded production host: the mail
      // is built on the server from the same `NEXT_PUBLIC_SITE_URL` the pages use.
      expect(mail.text).toContain(readStack().baseUrl)
      // Three blank lines above the call to action is a bug M9 shipped and fixed. A
      // body is text somebody reads, so the shape of it is worth an assertion.
      expect(mail.text).not.toContain('\n\n\n')
    }
  })

  await test.step('running it again sends nothing, which is the point', async () => {
    expect((await tick(request)).status()).toBe(200)
    expect((await tick(request)).status()).toBe(200)

    // Still three. `notifications` is written before the send under a unique key, so a
    // scheduler firing every five minutes claims each message exactly once.
    expect(mineOnly(await outbox(request))).toHaveLength(3)
  })

  await league.close()
})
