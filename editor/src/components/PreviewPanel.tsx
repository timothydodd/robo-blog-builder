import { useEffect, useState } from "react";
import { Eye, Square, ExternalLink, Loader2 } from "lucide-react";
import { Button } from "./ui/Button";

interface Status {
  running: boolean;
  url: string | null;
  port: number;
  started_at: string | null;
}

export function PreviewPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      const res = await fetch("/api/preview/status");
      if (!res.ok) return;
      setStatus(await res.json());
    } catch { /* editor server may be restarting; ignore */ }
  }

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, []);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/preview/start", { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) setError(body.error || `start failed (${res.status})`);
      else setStatus(body);
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/preview/stop", { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.error || `stop failed (${res.status})`);
      } else {
        await refresh();
      }
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  const running = !!status?.running;

  return (
    <div className="p-3 border-t border-zinc-200 space-y-2">
      <Button
        onClick={running ? stop : start}
        disabled={busy}
        className="w-full"
        variant={running ? "danger" : "secondary"}
      >
        {busy ? (
          <><Loader2 size={14} className="animate-spin" /> {running ? "Stopping…" : "Starting…"}</>
        ) : running ? (
          <><Square size={14} /> Stop preview</>
        ) : (
          <><Eye size={14} /> Start preview</>
        )}
      </Button>
      <div className="flex items-center justify-between text-[11px] text-zinc-500 px-1">
        <span>
          {running && status?.url ? (
            <>Preview on port {status.port}</>
          ) : error ? (
            <span className="text-red-600">{error}</span>
          ) : (
            <>Serves built site/</>
          )}
        </span>
        {running && status?.url && (
          <a
            href={status.url}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-[color:var(--color-brand)] inline-flex items-center gap-1"
          >
            <ExternalLink size={11} /> Open
          </a>
        )}
      </div>
    </div>
  );
}
