import ProgressLink from "@/components/ProgressLink";
import ThemeToggle from "@/components/ThemeToggle";

export default function SiteHeader({ children }: { children?: React.ReactNode }) {
  return (
    <header className="sticky top-3 z-30 mx-auto w-[calc(100%-1.5rem)] max-w-[1320px]">
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[18px] border border-line/70 bg-card/85 py-1.5 pl-5 pr-2 shadow-[var(--header-shadow)] backdrop-blur-xl">
        <ProgressLink href="/" className="flex items-center gap-2.5">
          <span
            className="flex h-7 w-7 items-center justify-center rounded-[9px] bg-ink text-on-ink"
            aria-hidden="true"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
              <path d="M12 4 20 20H4L12 4Z" fill="#f26a1b" />
              <path d="M12 9.5 16.2 18H7.8L12 9.5Z" fill="#fff" />
            </svg>
          </span>
          <span className="text-[1.3rem] font-semibold tracking-[-0.045em]">Autopilot</span>
        </ProgressLink>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {children}
          <div className="pr-1">
            <ThemeToggle />
          </div>
        </div>
      </div>
    </header>
  );
}
