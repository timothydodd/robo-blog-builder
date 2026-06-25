import { useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { Layout } from "@/components/Layout";
import { PostsList } from "@/routes/PostsList";
import { PostEdit } from "@/routes/PostEdit";
import { Tags } from "@/routes/Tags";
import { Images } from "@/routes/Images";
import { Settings } from "@/routes/Settings";
import { Setup } from "@/routes/Setup";
import { ToastProvider } from "@/components/ui/Toast";
import { api } from "@/lib/api";

type Phase = "loading" | "setup" | "ready" | "error";

export default function App() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<string | null>(null);

  async function checkStatus() {
    try {
      const s = await api.getSetupStatus();
      setPhase(s.initialized ? "ready" : "setup");
    } catch (e: any) {
      setError(e.message || "Failed to reach the editor server");
      setPhase("error");
    }
  }

  useEffect(() => { checkStatus(); }, []);

  if (phase === "loading") {
    return (
      <div className="min-h-screen bg-zinc-50 flex items-center justify-center text-zinc-500">
        <Loader2 className="animate-spin mr-2" size={18} /> Loading…
      </div>
    );
  }

  if (phase === "error") {
    return (
      <div className="min-h-screen bg-zinc-50 flex items-center justify-center px-6">
        <div className="max-w-md text-center">
          <h1 className="text-xl font-semibold text-zinc-900 mb-2">Editor unreachable</h1>
          <p className="text-sm text-zinc-600">{error}</p>
          <button onClick={() => { setPhase("loading"); checkStatus(); }} className="mt-4 text-sm text-[color:var(--color-brand)] underline">
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (phase === "setup") {
    return (
      <ToastProvider>
        <Setup onComplete={() => { setPhase("loading"); checkStatus(); }} />
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<Navigate to="/posts" replace />} />
            <Route path="/posts" element={<PostsList kind="posts" />} />
            <Route path="/posts/:slug" element={<PostEdit kind="posts" />} />
            <Route path="/pages" element={<PostsList kind="pages" />} />
            <Route path="/pages/:slug" element={<PostEdit kind="pages" />} />
            <Route path="/tags" element={<Tags />} />
            <Route path="/images" element={<Images />} />
            <Route path="/settings" element={<Settings />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ToastProvider>
  );
}
