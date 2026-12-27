import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSessionUserId } from '@/lib/auth'
import { JoinCodeForm } from './join-code-form'

/**
 * For a code that arrived as text rather than as a link. The form navigates to
 * /join/<code>, so there is one page deciding whether a code is good and one set of
 * messages explaining why it is not.
 */
export default async function JoinPage() {
  const userId = await getSessionUserId()
  if (!userId) redirect('/sign-in?next=/join')

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 px-5 py-12">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Join a league</h1>
        <p className="mt-1 text-sm opacity-70">
          Enter the six-character code the commissioner sent you.
        </p>
      </div>

      <JoinCodeForm />

      <Link href="/leagues" className="text-sm underline underline-offset-4 opacity-70">
        Your leagues
      </Link>
    </main>
  )
}
