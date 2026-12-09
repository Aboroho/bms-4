import { ArrowRight, Database, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { getDatabaseSetupMessage } from "@/lib/env";

export const dynamic = "force-dynamic";

export default function SetupPage() {
  const issue = getDatabaseSetupMessage();
  return (
    <main className="min-h-screen bg-[#f6f8f6] px-5 py-12">
      <div className="mx-auto max-w-2xl">
        <div className="mb-8 flex items-center gap-3">
          <span className="brand-mark">S&amp;C</span>
          <div><div className="text-sm font-bold text-[#203b30]">Sole &amp; Carry</div><div className="mt-1 text-[10px] uppercase tracking-[.12em] text-slate-400">Business management</div></div>
        </div>
        <section className="card p-7 sm:p-9">
          <div className="mb-5 grid h-12 w-12 place-items-center rounded-2xl bg-[#e9f3ec] text-[#376d4f]"><Database size={22} /></div>
          <p className="page-eyebrow">First-time setup</p>
          <h1 className="page-title">Connect your business workspace</h1>
          <p className="mt-3 max-w-xl text-[13px] leading-6 text-slate-500">Operational data is stored in MySQL/MariaDB. Configure the database and auth environment before signing in. This screen is shown instead of fake sample balances when the backend is not configured.</p>
          <div className="banner banner-warning mt-6"><ShieldCheck size={16} className="mt-0.5 shrink-0" /><div><strong>Setup status:</strong> {issue ?? "Database settings are present. Apply migrations and seed an administrator before signing in."}</div></div>
          <ol className="mt-7 space-y-4 text-[12px] leading-5 text-slate-600">
            <li className="flex gap-3"><span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-slate-100 text-[10px] font-bold">1</span><span>Copy <code className="rounded bg-slate-100 px-1.5 py-0.5">.env.example</code> to <code className="rounded bg-slate-100 px-1.5 py-0.5">.env</code> and set the MySQL URL plus a unique 32+ character Better Auth secret.</span></li>
            <li className="flex gap-3"><span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-slate-100 text-[10px] font-bold">2</span><span>Apply the schema with <code className="rounded bg-slate-100 px-1.5 py-0.5">npm run db:migrate -- --name init</code>.</span></li>
            <li className="flex gap-3"><span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-slate-100 text-[10px] font-bold">3</span><span>Set a strong initial admin password and run <code className="rounded bg-slate-100 px-1.5 py-0.5">npm run db:seed</code>, then start the app with <code className="rounded bg-slate-100 px-1.5 py-0.5">npm run dev</code>.</span></li>
          </ol>
          <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-6">
            <Link href="/login" className="button button-primary">Continue to sign in <ArrowRight size={15} /></Link>
            <span className="text-[10px] text-slate-400">Only continue after the database is reachable.</span>
          </div>
        </section>
        <p className="mt-5 text-center text-[10px] text-slate-400">Currency: BDT · Business timezone: Asia/Dhaka · Database: MySQL/MariaDB</p>
      </div>
    </main>
  );
}
