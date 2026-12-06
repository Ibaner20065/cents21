"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

const COUNTRY_CODES = [
  { code: "+39", label: "IT (+39)" },
  { code: "+91", label: "IN (+91)" },
  { code: "+1", label: "US/CA (+1)" },
  { code: "+44", label: "UK (+44)" },
  { code: "+49", label: "DE (+49)" },
  { code: "+33", label: "FR (+33)" },
  { code: "+34", label: "ES (+34)" },
  { code: "+41", label: "CH (+41)" },
  { code: "+31", label: "NL (+31)" },
  { code: "+90", label: "TR (+90)" },
  { code: "+998", label: "UZ (+998)" },
];

export function AccessLogin({ embedded = false }: { embedded?: boolean }) {
  const router = useRouter();
  const [countryCode, setCountryCode] = useState("+91");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [accessCode, setAccessCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          countryCode,
          phoneNumber,
          accessCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Sign in failed.");
        return;
      }
      router.replace("/dashboard");
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const card = (
    <div className="rounded-2xl border border-pink-200/90 bg-pink-50/85 p-6 shadow-md shadow-pink-950/10 backdrop-blur-md">
      <div className="mb-5">
        <h2 className="font-gothic-display text-2xl tracking-wide text-rose-950">
          {embedded ? "Admin Sign In" : "CEnT@HOME Monitor"}
        </h2>
        <p className="mt-1.5 text-sm text-rose-800">
          Enter your authorized phone number and private access code to manage
          monitoring controls.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-rose-300 bg-rose-100/90 px-3.5 py-2.5 text-sm font-bold text-rose-900"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="phone-input"
            className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-rose-700"
          >
            Phone Number
          </label>
          <div className="flex gap-2">
            <select
              aria-label="Country code"
              value={countryCode}
              onChange={(e) => setCountryCode(e.target.value)}
              className="rounded-xl border border-pink-300 bg-white/85 px-2.5 py-3 text-sm font-bold text-rose-950 focus:border-rose-500 focus:outline-none"
            >
              {COUNTRY_CODES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
            <input
              id="phone-input"
              type="tel"
              inputMode="tel"
              autoComplete="tel-national"
              required
              placeholder="9876543210"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              className="min-w-0 flex-1 rounded-xl border border-pink-300 bg-white/85 px-3.5 py-3 text-base text-rose-950 placeholder:text-rose-300 focus:border-rose-500 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="access-code-input"
            className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-rose-700"
          >
            Private Access Code
          </label>
          <input
            id="access-code-input"
            type="password"
            autoComplete="current-password"
            required
            placeholder="Enter access code"
            value={accessCode}
            onChange={(e) => setAccessCode(e.target.value)}
            className="w-full rounded-xl border border-pink-300 bg-white/85 px-3.5 py-3 text-base text-rose-950 placeholder:text-rose-300 focus:border-rose-500 focus:outline-none"
          />
        </div>

        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-xl bg-rose-600 px-4 py-3 text-sm font-bold tracking-wider text-pink-50 shadow-sm transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading ? "Signing in..." : "Continue"}
        </button>
      </form>
    </div>
  );

  if (embedded) {
    return card;
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-10">
      {card}
    </main>
  );
}
