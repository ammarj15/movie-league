'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { post, send } from '@/lib/client/api'

/**
 * The menu in the top right of every signed-in page.
 *
 * Three of beta's six findings were the same finding: a capability the API had and the
 * UI had nowhere to put. Signing out did not exist at all; `/join` and `/join/[code]`
 * worked perfectly and were linked from nothing; and the display-name form was at the
 * bottom of `/leagues`, below the create form, where nobody looking for a setting would
 * think to scroll. A header with a wordmark and 300px of nothing beside it was the
 * place all three belonged.
 *
 * Deliberately not a `<details>`, which would have been less code: a details element
 * closes on a click inside itself and not on a click outside, so a menu built from one
 * stays open behind whatever you open next. Escape and outside-click are what make this
 * a menu rather than a disclosure, and both are below.
 *
 * **It takes no props, and fetches the name it shows.** `app/shell.tsx` renders this,
 * and `shell.tsx` is rendered in turn by `app/error.tsx` and the sign-in form, both of
 * which are `'use client'` -- so the shell is a module the browser downloads, and a
 * `getProfile` call in it would have put `@/lib/db` in the client bundle.
 * `client-boundary.test.ts` caught exactly that. Asking `GET /api/me` over HTTP is what
 * a mobile client would do, which is the architecture rule rather than a workaround.
 */
export function AccountMenu() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [displayName, setDisplayName] = useState<string | null>(null)
  const container = useRef<HTMLDivElement>(null)

  /**
   * On first open, not on mount. The name is a subtitle inside a closed menu, and a
   * request per page load to render something nobody has looked at is a request this
   * app -- on a `max: 1` pool -- should not make. By the time the menu is open the
   * answer is already on its way.
   */
  useEffect(() => {
    if (!open || displayName !== null) return

    const controller = new AbortController()
    void send<{ displayName: string }>('/api/me', 'GET', undefined, controller.signal)
      .then((me) => setDisplayName(me.displayName))
      // Silent, and the line simply does not render. A menu whose job is to get you
      // out should not show an error because it could not read your name.
      .catch(() => {})

    return () => controller.abort()
  }, [open, displayName])

  useEffect(() => {
    if (!open) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    // `pointerdown`, not `click`: a click fires after the pressed element has already
    // taken focus and, for a link, after navigation has begun -- so a menu closing on
    // click flickers on the way out of the page.
    const onPointerDown = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }

    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  const signOut = async () => {
    setSigningOut(true)
    try {
      await post('/api/auth/sign-out')
    } catch {
      // Deliberately ignored, and the navigation below happens anyway. A sign-out that
      // reports a failure and leaves you on a signed-in page is the worst of both: the
      // cookies may well be gone, and the member is looking at a page that says they
      // are not. `/sign-in` re-reads the session and tells them the truth.
    }
    // `refresh` before `replace` so the Server Components re-render without the
    // session; `replace` rather than `push` so Back does not return to a page that
    // now has nothing to show.
    router.replace('/sign-in')
    router.refresh()
  }

  return (
    <div ref={container} className="relative">
      <button
        type="button"
        onClick={() => setOpen((was) => !was)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Account and settings"
        className="border-ink/15 hover:bg-ink/5 flex size-11 items-center justify-center rounded-lg border"
      >
        <GearIcon />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Account and settings"
          // `w-56` and right-aligned: at 375px the header is 335px of content, so a
          // menu anchored to the right edge of an 44px button has room to open inwards
          // without a measurement or a positioning library.
          className="border-ink/15 bg-paper absolute right-0 z-20 mt-2 flex w-56 flex-col rounded-xl border p-1 shadow-lg"
        >
          {displayName && (
            <p className="truncate px-3 py-2 text-sm opacity-60">Signed in as {displayName}</p>
          )}

          <MenuLink href="/settings" onNavigate={() => setOpen(false)}>
            Settings
          </MenuLink>
          <MenuLink href="/join" onNavigate={() => setOpen(false)}>
            Join a league
          </MenuLink>
          <MenuLink href="/about" onNavigate={() => setOpen(false)}>
            About and credits
          </MenuLink>

          <hr className="border-ink/10 my-1" />

          <button
            type="button"
            role="menuitem"
            onClick={() => void signOut()}
            disabled={signingOut}
            className="hover:bg-ink/5 min-h-11 rounded-lg px-3 text-left text-base disabled:opacity-50"
          >
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      )}
    </div>
  )
}

function MenuLink({
  href,
  onNavigate,
  children,
}: {
  href: string
  onNavigate: () => void
  children: React.ReactNode
}) {
  return (
    <Link
      href={href}
      role="menuitem"
      onClick={onNavigate}
      className="hover:bg-ink/5 flex min-h-11 items-center rounded-lg px-3 text-base"
    >
      {children}
    </Link>
  )
}

/** Inline rather than a file, because it is the only icon in the app. */
function GearIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-5"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  )
}
