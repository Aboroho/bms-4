import type { ReactNode } from "react";

export function StatCard({ label, value, footnote, icon, tone = "" }: { label: string; value: string | number; footnote?: string; icon: ReactNode; tone?: string }) {
  return (
    <div className="card stat-card">
      <span className={`stat-icon ${tone}`}>{icon}</span>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {footnote ? <div className="stat-foot">{footnote}</div> : null}
    </div>
  );
}
