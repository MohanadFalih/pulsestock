/**
 * Top bar (cleaned 8 Dec 2026): page name and a refresh button only. The old
 * date window, product search and alert bell came from the archived pages and
 * the pre-rulebook decision engine, so they are gone; Guardian alerts will
 * live on the Guardian page.
 */
import { useState } from "react";
import { useLocation } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { isLiveMode, loadLiveData } from "@/data/liveSync";
import { cn } from "@/lib/utils";

const TITLES: Record<string, string> = {
  "/": "Guardian",
  "/profit": "Real Profit",
  "/resale": "Resale ladder",
  "/clearance": "Clearance",
  "/archive": "Archive",
};

export function Topbar() {
  const { pathname } = useLocation();
  const title = TITLES[pathname] ?? "Archive";
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    if (busy) return;
    setBusy(true);
    if (!isLiveMode()) {
      window.location.reload();
      return;
    }
    // Re-fetch the latest synced snapshot (Odoo and Meta sync every ~20–30 min), then reload.
    void loadLiveData().then((ok) => {
      if (!ok) toast.error("Refresh failed — keeping current data");
      window.location.reload();
    });
  };

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-4 border-b border-hairline bg-surface/85 px-6 backdrop-blur">
      <span className="text-[13px] font-medium text-text-primary">{title}</span>
      <button
        onClick={refresh}
        title="Load the latest synced data (the sync itself runs every ~20–30 minutes)"
        className="ml-auto flex h-8 items-center gap-2 rounded-lg border border-hairline bg-panel px-3 text-[12.5px] font-medium text-text-secondary transition-colors hover:border-bright hover:text-text-primary"
      >
        <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} />
        Refresh data
      </button>
    </header>
  );
}
