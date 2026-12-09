import { Search } from "lucide-react";
import type { ReactNode } from "react";

export function SearchToolbar({ placeholder, query, children }: { placeholder: string; query?: string; children?: ReactNode }) {
  return (
    <div className="toolbar">
      <form action="" className="search-box">
        <Search size={16} />
        <input className="search-input" type="search" name="q" defaultValue={query} placeholder={placeholder} aria-label={placeholder} />
      </form>
      {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
    </div>
  );
}
