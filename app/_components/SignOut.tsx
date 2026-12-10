"use client";

export function SignOut() {
  return (
    <button
      type="button"
      onClick={async () => {
        await fetch("/api/v1/session", { method: "DELETE" });
        window.location.href = "/login";
      }}
    >
      Sign out
    </button>
  );
}
