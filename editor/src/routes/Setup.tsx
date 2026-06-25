import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, Rocket, Terminal, AlertTriangle } from "lucide-react";
import { api, type SetupPayload } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { Input, Label, Textarea } from "@/components/ui/Input";
import { cn } from "@/lib/utils";

type Initial = "blank" | "ghost" | "keep";
type PublishMode = "none" | "commit" | "commit-push";
interface LogLine { kind: "stdout" | "stderr" | "meta"; text: string; }

export function Setup({ onComplete }: { onComplete: () => void }) {
  useEffect(() => { document.title = "Setup · Robo Blog Editor"; }, []);

  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [author, setAuthor] = useState("");
  const [accent, setAccent] = useState("#C2368F");
  const [initial, setInitial] = useState<Initial>("blank");
  const [createSample, setCreateSample] = useState(true);

  const [ghostFile, setGhostFile] = useState<File | null>(null);
  const [ghostSourceUrl, setGhostSourceUrl] = useState("");

  const [publishMode, setPublishMode] = useState<PublishMode>("none");
  const [remote, setRemote] = useState("origin");
  const [branch, setBranch] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Ghost import phase state — shown inline after the initial POST succeeds.
  const [importing, setImporting] = useState(false);
  const [importDone, setImportDone] = useState<null | { code: number | null }>(null);
  const [logLines, setLogLines] = useState<LogLine[]>([]);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logLines]);

  function validate(): string | null {
    if (!title.trim()) return "Site title is required";
    if (!/^https?:\/\//i.test(url)) return "Public URL must start with http:// or https://";
    if (!/^#[0-9a-fA-F]{3,8}$/.test(accent)) return "Accent color must be a hex value, e.g. #C2368F";
    if (initial === "ghost") {
      if (!ghostFile) return "Attach a Ghost JSON export";
      if (!/^https?:\/\//i.test(ghostSourceUrl)) return "Ghost source URL must start with http(s)://";
    }
    return null;
  }

  async function submit() {
    setError(null);
    const v = validate();
    if (v) { setError(v); return; }

    setSubmitting(true);

    try {
      const payload: SetupPayload = {
        title: title.trim(),
        description: description.trim() || null,
        url: url.trim(),
        author: author.trim() || null,
        accent_color: accent,
        initial,
        createSamplePost: createSample,
        publish: publishMode === "none"
          ? null
          : { mode: publishMode, remote: remote.trim() || "origin", branch: branch.trim() || undefined },
      };

      await api.runSetup(payload);

      if (initial === "ghost") {
        await runGhostImport();
      } else {
        // Setup complete — bubble up so the shell re-checks status and swaps to the editor.
        onComplete();
      }
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setSubmitting(false);
    }
  }

  async function runGhostImport() {
    if (!ghostFile) return;
    setImporting(true);
    setImportDone(null);
    setLogLines([]);

    const fd = new FormData();
    fd.append("file", ghostFile);
    fd.append("sourceUrl", ghostSourceUrl.trim());
    fd.append("targetUrl", url.trim());

    try {
      const res = await fetch("/api/setup/import-ghost", { method: "POST", body: fd });
      if (!res.ok || !res.body) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b.error || `import failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finalCode: number | null = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() || "";
        for (const part of parts) {
          const line = part.replace(/^data: /, "").trim();
          if (!line) continue;
          try {
            const { type, data } = JSON.parse(line);
            if (type === "stdout" || type === "stderr") {
              const text = String(data).replace(/\n$/, "");
              setLogLines(l => [...l, { kind: type, text }]);
            } else if (type === "start") {
              setLogLines(l => [...l, { kind: "meta", text: `import started ${new Date(data.time).toLocaleTimeString()}` }]);
            } else if (type === "done") {
              finalCode = data.code;
              setLogLines(l => [...l, { kind: "meta", text: `exit ${data.code} in ${(data.duration_ms / 1000).toFixed(1)}s` }]);
            } else if (type === "error") {
              setLogLines(l => [...l, { kind: "stderr", text: String(data) }]);
            }
          } catch { /* ignore malformed line */ }
        }
      }

      setImportDone({ code: finalCode });
    } catch (e: any) {
      setLogLines(l => [...l, { kind: "stderr", text: e.message || String(e) }]);
      setImportDone({ code: 1 });
    } finally {
      setImporting(false);
    }
  }

  // After a successful Ghost import, one-click finish.
  if (importDone?.code === 0) {
    return (
      <CompletionScreen logLines={logLines} onFinish={onComplete} />
    );
  }

  return (
    <div className="min-h-screen bg-zinc-50">
      <div className="max-w-2xl mx-auto px-6 py-12">
        <header className="mb-8">
          <div className="inline-flex items-center gap-2 text-[color:var(--color-brand)] text-sm font-medium mb-3">
            <Rocket size={16} /> Welcome
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-zinc-900">Set up your blog</h1>
          <p className="text-zinc-600 mt-2 text-sm">
            This is a one-time setup. Everything you enter here can be changed later from the Settings page.
          </p>
        </header>

        <div className="space-y-8 bg-white border border-zinc-200 rounded-xl p-6">
          <Section title="Site basics">
            <Field>
              <Label>Site title</Label>
              <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="My Blog" autoFocus />
            </Field>
            <Field>
              <Label>Public URL</Label>
              <Input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://example.com" />
              <p className="text-[11px] text-zinc-500 mt-1">Used for RSS, sitemap, and canonical URLs. Must start with http:// or https://.</p>
            </Field>
            <Field>
              <Label>Short description</Label>
              <Textarea value={description} onChange={e => setDescription(e.target.value)} rows={2} placeholder="Optional — a sentence about the blog." />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field>
                <Label>Your name</Label>
                <Input value={author} onChange={e => setAuthor(e.target.value)} placeholder="Optional" />
              </Field>
              <Field>
                <Label>Accent color</Label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={accent}
                    onChange={e => setAccent(e.target.value.toUpperCase())}
                    className="h-9 w-12 rounded-md border border-zinc-300 bg-white cursor-pointer"
                  />
                  <Input value={accent} onChange={e => setAccent(e.target.value)} className="flex-1 font-mono" />
                </div>
              </Field>
            </div>
          </Section>

          <Section title="Initial content">
            <RadioGroup
              value={initial}
              onChange={(v: Initial) => setInitial(v)}
              options={[
                { value: "blank", label: "Start blank", hint: "empty content with an optional sample post" },
                { value: "ghost", label: "Import from Ghost", hint: "upload a Ghost JSON export" },
                { value: "keep",  label: "Keep existing content/", hint: "I've already populated content/" },
              ]}
            />
            {initial === "blank" && (
              <label className="flex items-center gap-2 text-sm text-zinc-700 mt-2">
                <input
                  type="checkbox"
                  checked={createSample}
                  onChange={e => setCreateSample(e.target.checked)}
                  className="rounded border-zinc-300"
                />
                Create a "Hello, world" sample post
              </label>
            )}
            {initial === "ghost" && (
              <div className="space-y-3 mt-2 p-4 bg-zinc-50 rounded-md border border-zinc-200">
                <Field>
                  <Label>Ghost JSON export</Label>
                  <input
                    type="file"
                    accept="application/json,.json"
                    onChange={e => setGhostFile(e.target.files?.[0] || null)}
                    className="block w-full text-sm text-zinc-700 file:mr-3 file:px-3 file:py-1.5 file:rounded-md file:border-0 file:bg-zinc-900 file:text-white file:text-xs file:font-medium file:cursor-pointer file:hover:bg-zinc-700"
                  />
                  {ghostFile && (
                    <p className="text-[11px] text-zinc-500 mt-1">{ghostFile.name} ({Math.round(ghostFile.size / 1024)} KB)</p>
                  )}
                </Field>
                <Field>
                  <Label>Source Ghost site URL</Label>
                  <Input
                    value={ghostSourceUrl}
                    onChange={e => setGhostSourceUrl(e.target.value)}
                    placeholder="https://your-old-ghost-site.com"
                  />
                  <p className="text-[11px] text-zinc-500 mt-1">Needed to rewrite image URLs and download media.</p>
                </Field>
              </div>
            )}
          </Section>

          <Section title="Publish">
            <RadioGroup
              value={publishMode}
              onChange={(v: PublishMode) => setPublishMode(v)}
              options={[
                { value: "none",        label: "None",                    hint: "run build by hand, commit later" },
                { value: "commit",      label: "git commit (local only)", hint: "stage + commit content/ and site/" },
                { value: "commit-push", label: "git commit + push",       hint: "commit then push to the remote" },
              ]}
            />
            {publishMode === "commit-push" && (
              <div className="grid grid-cols-2 gap-4 mt-2 p-4 bg-zinc-50 rounded-md border border-zinc-200">
                <Field>
                  <Label>Remote</Label>
                  <Input value={remote} onChange={e => setRemote(e.target.value)} />
                </Field>
                <Field>
                  <Label>Branch</Label>
                  <Input value={branch} onChange={e => setBranch(e.target.value)} placeholder="(current HEAD)" />
                </Field>
              </div>
            )}
          </Section>

          {error && (
            <div className="flex items-start gap-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-3">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" /> <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end pt-2 border-t border-zinc-200">
            <Button onClick={submit} disabled={submitting || importing} className="min-w-[8rem]">
              {submitting || importing ? (
                <><Loader2 size={14} className="animate-spin" /> Setting up…</>
              ) : (
                <><Rocket size={14} /> Finish setup</>
              )}
            </Button>
          </div>
        </div>

        {(importing || logLines.length > 0) && (
          <div className="mt-6 rounded-xl bg-zinc-950 text-zinc-100 shadow-lg border border-zinc-800 overflow-hidden">
            <div className="flex items-center gap-2 px-4 py-2.5 border-b border-zinc-800 text-sm font-medium">
              <Terminal size={14} className="text-zinc-400" />
              <span>Ghost import</span>
              {importing && <Loader2 size={13} className="animate-spin text-zinc-400" />}
              {importDone?.code === 0 && <CheckCircle2 size={13} className="text-emerald-400" />}
              {importDone && importDone.code !== 0 && <AlertTriangle size={13} className="text-red-400" />}
            </div>
            <div ref={logRef} className="max-h-[40vh] overflow-auto scrollbar-thin font-mono text-[12.5px] leading-relaxed p-4 whitespace-pre-wrap">
              {logLines.length === 0 ? (
                <span className="text-zinc-500">Starting import…</span>
              ) : logLines.map((l, i) => (
                <div key={i} className={cn(
                  l.kind === "stderr" ? "text-red-300" :
                  l.kind === "meta"   ? "text-zinc-500 italic" :
                  "text-zinc-200"
                )}>{l.text}</div>
              ))}
            </div>
            {importDone && importDone.code !== 0 && (
              <div className="px-4 py-3 border-t border-zinc-800 text-xs text-zinc-400">
                Import failed. Fix the issue above (often a bad source URL or blocked image host) and click Finish setup to retry.
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">{title}</h2>
      {children}
    </section>
  );
}

function Field({ children }: { children: React.ReactNode }) {
  return <div>{children}</div>;
}

interface RadioOption<T> { value: T; label: string; hint?: string; }
function RadioGroup<T extends string>({
  value, onChange, options,
}: { value: T; onChange: (v: T) => void; options: RadioOption<T>[] }) {
  return (
    <div className="space-y-2">
      {options.map(o => (
        <label
          key={o.value}
          className={cn(
            "flex items-start gap-3 p-3 rounded-md border cursor-pointer transition",
            value === o.value
              ? "border-[color:var(--color-brand)] bg-[color:var(--color-brand)]/5"
              : "border-zinc-200 hover:border-zinc-300 bg-white"
          )}
        >
          <input
            type="radio"
            checked={value === o.value}
            onChange={() => onChange(o.value)}
            className="mt-0.5 accent-[color:var(--color-brand)]"
          />
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium text-zinc-900">{o.label}</div>
            {o.hint && <div className="text-xs text-zinc-500 mt-0.5">{o.hint}</div>}
          </div>
        </label>
      ))}
    </div>
  );
}

function CompletionScreen({ logLines, onFinish }: { logLines: LogLine[]; onFinish: () => void }) {
  const imgLine = logLines.find(l => /^Images:/.test(l.text))?.text || "";
  const postsLine = logLines.find(l => /^Posts:/.test(l.text))?.text || "";
  return (
    <div className="min-h-screen bg-zinc-50 flex items-center justify-center px-6 py-12">
      <div className="max-w-lg w-full bg-white border border-zinc-200 rounded-xl p-8 text-center">
        <div className="inline-flex items-center justify-center h-12 w-12 rounded-full bg-emerald-50 text-emerald-600 mb-4">
          <CheckCircle2 size={24} />
        </div>
        <h1 className="text-2xl font-semibold text-zinc-900 mb-2">Setup complete</h1>
        <p className="text-sm text-zinc-600 mb-4">Your content has been imported.</p>
        {(postsLine || imgLine) && (
          <div className="text-xs text-zinc-500 font-mono space-y-1 mb-6">
            {postsLine && <div>{postsLine}</div>}
            {imgLine && <div>{imgLine}</div>}
          </div>
        )}
        <Button onClick={onFinish} className="w-full">Open the editor</Button>
      </div>
    </div>
  );
}
