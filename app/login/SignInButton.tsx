"use client";

import { useState } from "react";

export function SignInButton({ userId, label }: { userId: string; label: string }) {
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  return (
    <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
      {state === "error" ? (
        <span className="badge err" role="alert">
          Sign-in failed — is the database seeded?
        </span>
      ) : null}
      <button
        className="btn"
        type="button"
        disabled={state === "busy"}
        onClick={async () => {
          setState("busy");
          const r = await fetch("/api/v1/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ user_id: userId }),
          });
          if (r.ok) window.location.href = "/";
          else setState("error");
        }}
      >
        {state === "busy" ? "Signing in…" : label}
      </button>
    </span>
  );
}
