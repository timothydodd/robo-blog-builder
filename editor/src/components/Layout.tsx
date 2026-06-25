import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { FileText, Files, Tag, Image, Settings, Home } from "lucide-react";
import { cn } from "@/lib/utils";
import { BuildPanel } from "./BuildPanel";
import { PreviewPanel } from "./PreviewPanel";
import { confirmDiscard } from "@/lib/dirty";
import { api } from "@/lib/api";

const nav = [
  { to: "/posts", label: "Posts", icon: FileText },
  { to: "/pages", label: "Pages", icon: Files },
  { to: "/tags", label: "Tags", icon: Tag },
  { to: "/images", label: "Images", icon: Image },
  { to: "/settings", label: "Settings", icon: Settings },
];

export function Layout() {
  const [title, setTitle] = useState<string>("");
  const [logo, setLogo] = useState<string | null>(null);

  async function refresh() {
    try {
      const s = await api.getSite();
      setTitle(s.title || "");
      setLogo(s.logo || null);
      // Keep the browser tab title in sync with the site so users who have
      // multiple editor tabs open can tell them apart. Falls back to a sensible
      // default when the site has no title set yet.
      document.title = s.title ? `${s.title} · Editor` : "Robo Blog Editor";
    } catch { /* server may be restarting; header stays with whatever we had */ }
  }

  useEffect(() => {
    refresh();
    // Settings saves fire this event so the sidebar picks up title/logo changes
    // without a full page reload.
    const handler = () => refresh();
    window.addEventListener("site-updated", handler);
    return () => window.removeEventListener("site-updated", handler);
  }, []);

  return (
    <div className="h-full flex">
      <aside className="w-56 shrink-0 border-r border-zinc-200 bg-white flex flex-col">
        <div className="h-14 flex items-center px-4 border-b border-zinc-200 gap-2 overflow-hidden">
          {logo ? (
            <img
              src={logo}
              alt=""
              className="h-7 w-7 rounded object-cover shrink-0"
            />
          ) : (
            <Home size={16} className="text-[color:var(--color-brand)] shrink-0" />
          )}
          <span className="font-semibold tracking-tight truncate" title={title}>
            {title || "robo-blog"}
          </span>
        </div>
        <nav className="flex-1 p-2 space-y-0.5">
          {nav.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              onClick={(e) => { if (!confirmDiscard()) e.preventDefault(); }}
              className={({ isActive }) =>
                cn(
                  "flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium transition",
                  isActive
                    ? "bg-[#891A43]/10 text-[color:var(--color-brand)]"
                    : "text-zinc-700 hover:bg-zinc-100"
                )
              }
            >
              <Icon size={16} />
              {label}
            </NavLink>
          ))}
        </nav>
        <BuildPanel />
        <PreviewPanel />
        <div className="p-3 text-xs text-zinc-400 border-t border-zinc-200">
          Local editor · not deployed
        </div>
      </aside>
      <main className="flex-1 min-w-0 overflow-auto scrollbar-thin">
        <Outlet />
      </main>
    </div>
  );
}
