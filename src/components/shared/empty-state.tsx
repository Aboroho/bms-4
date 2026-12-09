import type { ReactNode } from "react";
import { Inbox } from "lucide-react";

export function EmptyState({ title, description, action, icon }: { title: string; description: string; action?: ReactNode; icon?: ReactNode }) {
  return <div className="empty-state"><div className="empty-icon">{icon ?? <Inbox size={20} />}</div><div className="empty-title">{title}</div><div className="empty-description">{description}</div>{action ? <div className="mt-4">{action}</div> : null}</div>;
}
