import ProgressLink from "@/components/ProgressLink";

export default function SiteHeader({ children }: { children?: React.ReactNode }) {
  return (
    <header className="sticky top-0 z-30 border-b-2 border-ink bg-paper">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <ProgressLink href="/" className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center border-2 border-ink bg-ticket">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="square"
              aria-hidden="true"
            >
              <path d="M5 19 19 5M9 5h10v10" />
            </svg>
          </span>
          <span className="text-lg font-black tracking-tight">AUTOPILOT</span>
        </ProgressLink>
        {children}
      </div>
    </header>
  );
}
