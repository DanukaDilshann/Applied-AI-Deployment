"use client";

import { useEffect, useRef, useState } from "react";

// Per-tenant company logo. Uploaded here once, it is stored server-side (Blob,
// keyed by the logged-in tenant) and automatically embedded into every RDL,
// Excel and PDF this tenant generates. "If a logo exists" it is shown below;
// uploading replaces it, and Remove clears it.
//
// Only PNG / JPEG are accepted (every output builder understands those).

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB

type LogoState = {
  hasLogo: boolean;
  logoUrl: string | null;
};

export default function LogoUploader() {
  const [state, setState] = useState<LogoState>({ hasLogo: false, logoUrl: null });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Load the tenant's existing logo (if any) on mount.
  useEffect(() => {
    let alive = true;
    fetch("/api/logo", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        if (d?.ok) setState({ hasLogo: !!d.hasLogo, logoUrl: d.logoUrl ?? null });
      })
      .catch(() => {
        /* no logo / not reachable — leave empty */
      });
    return () => {
      alive = false;
    };
  }, []);

  function pick() {
    fileRef.current?.click();
  }

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file later
    if (!file) return;

    if (!/^image\/(png|jpe?g)$/i.test(file.type)) {
      setMsg({ kind: "err", text: "Please choose a PNG or JPEG image." });
      return;
    }
    if (file.size > MAX_BYTES) {
      setMsg({ kind: "err", text: "Logo is too large (max 2 MB)." });
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || "");
      await upload(dataUrl, file.type);
    };
    reader.onerror = () => setMsg({ kind: "err", text: "Could not read the file." });
    reader.readAsDataURL(file);
  }

  async function upload(dataUrl: string, contentType: string) {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/logo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: dataUrl, contentType }),
      });
      const d = await res.json();
      if (!res.ok || !d?.ok) {
        setMsg({ kind: "err", text: d?.error || "Upload failed." });
        return;
      }
      // Prefer the stored URL; fall back to the just-uploaded data URL so the
      // preview shows immediately even if the SAS URL is slow.
      setState({ hasLogo: true, logoUrl: d.logoUrl || dataUrl });
      setMsg({ kind: "ok", text: "Logo saved — it will appear on the RDL, Excel and PDF." });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/logo", { method: "DELETE" });
      const d = await res.json();
      if (!res.ok || !d?.ok) {
        setMsg({ kind: "err", text: d?.error || "Could not remove the logo." });
        return;
      }
      setState({ hasLogo: false, logoUrl: null });
      setMsg({ kind: "ok", text: "Logo removed." });
    } catch (err) {
      setMsg({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="hf-toolbox">
      <div className="col-head">Logo</div>

      <div className="logo-area">
        {/* The slot itself is the uploader: click to pick, and once a logo is
            saved it previews right here. */}
        <button
          type="button"
          className="logo-slot"
          onClick={pick}
          disabled={busy}
          title={state.hasLogo ? "Click to replace the logo" : "Click to upload a logo"}
        >
          {state.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={state.logoUrl} alt="Logo" />
          ) : (
            <span className="logo-slot-ph">{busy ? "Working…" : "+ Upload logo"}</span>
          )}
        </button>

        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg"
          onChange={onFile}
          style={{ display: "none" }}
        />

        {state.hasLogo && (
          <button
            type="button"
            className="logo-remove"
            onClick={remove}
            disabled={busy}
            title="Remove the logo from reports"
          >
            Remove
          </button>
        )}
      </div>

      {msg && (
        <div
          className="map-hint"
          style={{
            marginTop: 8,
            color: msg.kind === "err" ? "#f08a84" : "#8ddfa3",
          }}
        >
          {msg.text}
        </div>
      )}
    </div>
  );
}
