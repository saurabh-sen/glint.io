import type { Metadata } from "next";
import { LoginForm } from "@/components/admin/login-form";
import { Logo } from "@/components/landing/chrome";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-sm">
        <Logo className="text-lg" />
        <h1 className="mt-6 text-2xl font-semibold tracking-tight">Sign in to Glint admin</h1>
        <p className="mt-1 text-sm text-muted">Dev placeholder auth: any password works.</p>
        <LoginForm />
      </div>
    </main>
  );
}
