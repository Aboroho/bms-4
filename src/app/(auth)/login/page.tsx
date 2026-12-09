"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";
import { authClient } from "@/lib/auth-client";

export default function LoginPage() {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const result = await authClient.signIn.email({
      email: String(form.get("email") ?? "").trim(),
      password: String(form.get("password") ?? ""),
      rememberMe: true,
    });
    setBusy(false);
    if (result.error) {
      setError(result.error.message ?? "Sign-in failed. Check your email and password.");
      return;
    }
    router.replace("/overview");
    router.refresh();
  }

  return (
    <main className="auth-frame">
      <section className="auth-visual" aria-label="Business management platform">
        <div className="sidebar-brand" style={{ padding: 0, border: 0 }}>
          <span className="brand-mark">S&C</span>
          <div><div className="brand-name">Sole &amp; Carry</div><div className="brand-caption">Retail operations</div></div>
        </div>
        <div className="auth-quote">
          <h1>Every detail,<br />in good hands.</h1>
          <p>A clearer view of stock, sales and store operations — built for the way footwear and accessories businesses actually work.</p>
        </div>
        <div className="auth-foot">Multi-store business management · Bangladesh</div>
      </section>
      <section className="auth-form-panel">
        <div className="auth-form">
          <div className="auth-brand-small"><span className="brand-mark">S&C</span> Sole &amp; Carry</div>
          <h2>Welcome back</h2>
          <p>Sign in to continue to your business workspace.</p>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="field-label" htmlFor="email">Email address</label>
              <div className="relative"><Mail size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input className="field !pl-10" id="email" name="email" type="email" autoComplete="username" placeholder="you@company.com" required /></div>
            </div>
            <div>
              <label className="field-label" htmlFor="password">Password</label>
              <div className="relative"><LockKeyhole size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input className="field !pl-10 !pr-11" id="password" name="password" type={showPassword ? "text" : "password"} autoComplete="current-password" placeholder="Enter your password" required minLength={12} /><button type="button" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword((value) => !value)} className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-700">{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button></div>
            </div>
            {error ? <div role="alert" className="banner banner-error">{error}</div> : null}
            <button type="submit" className="button button-primary w-full !mt-6" disabled={busy}>{busy ? "Signing in…" : "Sign in"}<ArrowRight size={15} /></button>
          </form>
          <p className="!mt-8 !mb-0 text-center !text-[10px] !text-slate-400">Access is provisioned by your administrator. New accounts are not self-registered.</p>
        </div>
      </section>
    </main>
  );
}
