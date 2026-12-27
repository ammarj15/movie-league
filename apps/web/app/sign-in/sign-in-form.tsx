'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { displayNameMaxLength } from '@movie-league/core'
import { otpMaxLength, otpMinLength } from '@/lib/otp'
import { post, patch } from '@/lib/client/api'

type Step = 'email' | 'code' | 'name'

/**
 * Email, then the code from the email, then -- on a first sign-in only -- a display name.
 *
 * One component rather than three routes: the three steps share the email address and
 * the pending state, and a half-finished sign-in is not something anyone should be able
 * to bookmark or reload into.
 *
 * `next` is where to land afterwards, already checked against `safeNextPath` by the
 * page that renders this. It is how an invite link survives a sign-in: follow
 * /join/ABC234 signed out and you come back to it rather than to a league list that
 * does not yet contain the league you were invited to.
 */
export function SignInForm({ next }: { next: string }) {
  const router = useRouter()
  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  const sendCode = () =>
    submit(async () => {
      await post('/api/auth/code', { email })
      setStep('code')
    })

  const verifyCode = () =>
    submit(async () => {
      const result = await post<{ needsDisplayName: boolean; displayName: string }>(
        '/api/auth/verify',
        { email, token: code },
      )

      if (result.needsDisplayName) {
        setDisplayName(result.displayName)
        setStep('name')
        return
      }
      router.push(next)
    })

  const saveName = () =>
    submit(async () => {
      await patch('/api/me', { displayName })
      router.push(next)
    })

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-5 py-12">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Movie League</h1>
        <p className="mt-1 text-sm opacity-70">{prompts[step]}</p>
      </div>

      {step === 'email' && (
        <Form onSubmit={sendCode} busy={busy} label="Send me a code">
          <Field
            label="Email"
            type="email"
            name="email"
            autoComplete="email"
            value={email}
            onChange={setEmail}
            required
          />
        </Form>
      )}

      {step === 'code' && (
        <Form onSubmit={verifyCode} busy={busy} label="Sign in">
          <Field
            label="Sign-in code"
            type="text"
            name="code"
            // Brings up the number pad on a phone without rejecting a pasted code the
            // way type="number" does.
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern={`\\d{${otpMinLength},${otpMaxLength}}`}
            maxLength={otpMaxLength}
            value={code}
            onChange={setCode}
            required
          />
          <button
            type="button"
            className="self-start text-sm underline underline-offset-4 opacity-70"
            onClick={() => setStep('email')}
          >
            Use a different address
          </button>
        </Form>
      )}

      {step === 'name' && (
        <Form onSubmit={saveName} busy={busy} label="Continue">
          <Field
            label="Display name"
            type="text"
            name="displayName"
            autoComplete="nickname"
            maxLength={displayNameMaxLength}
            value={displayName}
            onChange={setDisplayName}
            required
          />
        </Form>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </main>
  )
}

const prompts: Record<Step, string> = {
  email: 'Sign in with a code sent to your email.',
  code: 'Check your email and enter the code.',
  name: 'What should the league call you?',
}

function Form({
  onSubmit,
  busy,
  label,
  children,
}: {
  onSubmit: () => void
  busy: boolean
  label: string
  children: React.ReactNode
}) {
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      {children}
      <button
        type="submit"
        disabled={busy}
        className="bg-ink text-paper min-h-12 rounded-lg px-4 text-base font-medium disabled:opacity-50"
      >
        {busy ? 'Working…' : label}
      </button>
    </form>
  )
}

function Field({
  label,
  value,
  onChange,
  ...input
}: {
  label: string
  value: string
  onChange: (value: string) => void
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="opacity-70">{label}</span>
      <input
        {...input}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        // min-h-12 everywhere: a 48px target is the smallest comfortable tap area, and
        // 16px text is what stops iOS Safari zooming the page on focus.
        className="border-ink/20 bg-paper min-h-12 rounded-lg border px-3 text-base"
      />
    </label>
  )
}
