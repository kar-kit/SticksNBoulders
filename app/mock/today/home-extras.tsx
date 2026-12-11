import Link from "next/link";
import { Skeleton } from "@/components/ui/skeleton";
import { PRESS } from "@/components/mock/shell/press";
import { LIFTS } from "@/lib/mock/data";

/** New athlete: no best lifts yet. A friendly empty graph and one prompt. */
export function EmptyStats() {
  return (
    <section aria-label="Best lifts" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3">
      <h2 className="m-0 text-body font-semibold">Best lifts</h2>
      <div className="relative h-[110px]" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="absolute inset-x-0 border-t border-dashed border-border" style={{ top: `${(i / 3) * 100}%` }} />
        ))}
      </div>
      <p className="m-0 text-ui text-muted">
        No best lifts yet. Add your current {LIFTS.map((l) => l.label.toLowerCase()).join(", ")} and your progress will show up here.
      </p>
      <Link
        href="/mock/stats"
        className={`${PRESS} flex h-11 items-center justify-center rounded-control border border-border bg-background px-[18px] text-body font-medium`}
      >
        Add your best lifts
      </Link>
    </section>
  );
}

/** Loading: the shape of the page, reserving the height so nothing jumps when it arrives. */
export function StatsSkeleton() {
  return (
    <div aria-busy className="flex h-[236px] flex-col gap-3 rounded-card border border-border bg-surface p-3">
      <Skeleton className="h-5 w-24" />
      <Skeleton className="h-[110px] w-full" />
      <Skeleton className="h-5 w-full" />
    </div>
  );
}

export function TilesSkeleton() {
  return (
    <div aria-busy className="grid grid-cols-3 gap-3">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-[111px] rounded-card" />
      ))}
    </div>
  );
}

export function SessionSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4">
      <Skeleton className="h-4 w-28" />
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex flex-col gap-1.5">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3.5 w-24" />
        </div>
      ))}
    </div>
  );
}
