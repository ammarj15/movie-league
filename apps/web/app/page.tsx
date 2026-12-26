import { redirect } from 'next/navigation'
import { getSessionUserId } from '@/lib/auth'

export default async function HomePage() {
  const userId = await getSessionUserId()
  redirect(userId ? '/leagues' : '/sign-in')
}
