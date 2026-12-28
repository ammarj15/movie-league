/**
 * A league with three people in it, which is the smallest one that can play.
 *
 * Four of the six specs need one before they can begin, and building it is not what any
 * of them is about. It is still built the long way -- three real sign-ins, a real
 * invite code, two real joins -- because a league seeded straight into Postgres would
 * skip the capacity trigger, the roster lock and the profile creation, and those are
 * exactly the rules a later spec then leans on.
 *
 * **Addresses are namespaced per spec.** The database is shared by the whole run, and
 * `userIdFor` in the GoTrue fixture is a hash of the address -- so two specs using
 * `alice@...` would be the same person, in two browsers, with one league list. The
 * `prefix` is what keeps them apart.
 */

import type { Browser } from '@playwright/test'
import { createLeague, joinLeague, signIn, startSeason, type Member } from './member'
import { readStack } from './stack'

export interface League {
  readonly id: string
  readonly inviteCode: string
  /** Index 0 is the commissioner: they made the league. */
  readonly members: readonly [Member, Member, Member]
  close(): Promise<void>
}

const names = ['Ada', 'Bruno', 'Chi'] as const

export async function threeMemberLeague(browser: Browser, prefix: string): Promise<League> {
  const { baseUrl } = readStack()

  const members: Member[] = []
  for (const name of names) {
    members.push(
      await signIn(browser, baseUrl, `${prefix}-${name.toLowerCase()}@movie-league.test`, name),
    )
  }

  const [commissioner, ...rest] = members as [Member, Member, Member]
  const { id, inviteCode } = await createLeague(commissioner, `${prefix} Film Club`)

  for (const member of rest) await joinLeague(member, inviteCode)

  return {
    id,
    inviteCode,
    members: members as unknown as readonly [Member, Member, Member],
    close: async () => {
      for (const member of members) await member.close()
    },
  }
}

/** The same league, with a season already running and round 1 taking films. */
export async function leagueMidSeason(
  browser: Browser,
  prefix: string,
  options: { rounds: number; prompt: string },
): Promise<League> {
  const league = await threeMemberLeague(browser, prefix)
  await startSeason(league.members[0], league.id, options)
  return league
}
