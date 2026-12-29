import { PageShell } from '@/app/shell'
import { Bar, SkeletonPage } from '@/app/skeleton'

/** `/leagues` while `listLeaguesForUser` is in flight. Three rows, the usual number. */
export default function LoadingLeagues() {
  return (
    <PageShell>
      <SkeletonPage>
        <Bar className="h-7 w-48" />
        <div className="flex flex-col gap-2">
          {[0, 1, 2].map((row) => (
            <Bar key={row} className="h-12 w-full" />
          ))}
        </div>
      </SkeletonPage>
    </PageShell>
  )
}
