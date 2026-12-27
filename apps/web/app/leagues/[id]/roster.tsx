'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { del } from '@/lib/client/api'

export interface RosterMember {
  userId: string
  displayName: string
  role: 'commissioner' | 'member'
}

/**
 * The member list, with a Remove button beside each other member when the viewer is
 * the commissioner.
 *
 * There is no Leave button for an ordinary member. That is the product decision, not
 * an omission: the commissioner is the only person who can end a membership, theirs
 * included, and theirs only by handing the league over first.
 */
export function Roster({
  leagueId,
  members,
  viewerId,
  viewerIsCommissioner,
  maxMembers,
}: {
  leagueId: string
  members: RosterMember[]
  viewerId: string
  viewerIsCommissioner: boolean
  maxMembers: number
}) {
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)

  const remove = async (member: RosterMember) => {
    if (!window.confirm(`Remove ${member.displayName} from the league?`)) return

    setRemoving(member.userId)
    setError(null)
    try {
      await del(`/api/leagues/${leagueId}/members/${member.userId}`)
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not remove that member.')
    } finally {
      setRemoving(null)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-medium">
        Members{' '}
        <span className="text-sm font-normal opacity-60 tabular-nums">
          {members.length} of {maxMembers}
        </span>
      </h2>

      <ul className="flex flex-col gap-2">
        {members.map((member) => (
          <li
            key={member.userId}
            className="border-ink/15 flex min-h-12 items-center justify-between gap-3 rounded-lg border px-4 py-3"
          >
            <span className="min-w-0 truncate">
              {member.displayName}
              {member.userId === viewerId && <span className="opacity-60"> (you)</span>}
            </span>

            <span className="flex shrink-0 items-center gap-3">
              {member.role === 'commissioner' && (
                <span className="text-xs tracking-wide uppercase opacity-60">Commissioner</span>
              )}

              {viewerIsCommissioner && member.userId !== viewerId && (
                <button
                  type="button"
                  onClick={() => remove(member)}
                  disabled={removing !== null}
                  className="text-sm underline underline-offset-4 opacity-70 disabled:opacity-40"
                >
                  {removing === member.userId ? 'Removing…' : 'Remove'}
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </section>
  )
}
