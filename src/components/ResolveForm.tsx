"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch } from "@/lib/api-client";

export default function ResolveForm() {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!input.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/api/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: input.trim() }),
      });
      if (res.status === 404) {
        setError("Steam profile not found. Check the URL, vanity name or SteamID64.");
        return;
      }
      if (!res.ok) {
        setError(res.status === 400 ? "Please enter a Steam profile." : "Something went wrong. Please try again.");
        return;
      }
      const { steamId } = (await res.json()) as { steamId: string };
      router.push(`/u/${steamId}`);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="stack" noValidate>
      <label htmlFor="profile-input" style={{ display: "block", fontWeight: 600 }}>
        Steam profile
      </label>
      <div className="row">
        <input
          id="profile-input"
          type="text"
          name="profile"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="https://steamcommunity.com/id/yourname"
          autoComplete="off"
          spellCheck={false}
          aria-describedby="profile-help"
          aria-invalid={error ? true : undefined}
          style={{ flex: "1 1 260px", minWidth: 0 }}
          required
        />
        <button type="submit" className="primary" disabled={busy || !input.trim()}>
          {busy ? "Looking up…" : "Show wishlist"}
        </button>
      </div>
      <p id="profile-help" className="muted small" style={{ margin: 0 }}>
        Profile URL, vanity name, or SteamID64.
      </p>
      <p role="alert" className="error" style={{ margin: 0 }}>
        {error}
      </p>
    </form>
  );
}
