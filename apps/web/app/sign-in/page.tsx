import { safeNextPath } from '@/lib/next-path'
import { SignInForm } from './sign-in-form'

/**
 * A server component purely so `next` can be validated before it reaches the client.
 * Reading it with `useSearchParams` instead would work, but it would put the only
 * check standing between us and an open redirect inside a component that a future
 * refactor could render without it.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { next } = await searchParams
  const destination = typeof next === 'string' ? safeNextPath(next) : null

  return <SignInForm next={destination ?? '/leagues'} />
}
