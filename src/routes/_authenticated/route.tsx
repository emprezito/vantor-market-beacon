import {
  createFileRoute,
  redirect,
  Outlet,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAccount } from "@/hooks/use-account";
import { DesktopSidebar, MobileBottomNav, MobileHeader } from "@/components/app-nav";
import { isPartnerRole, isPlatformAdmin } from "@/lib/partner";
import { useMarketCatalog } from "@/hooks/use-market-catalog";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ location }) => {
    const { data } = await supabase.auth.getUser();
    if (!data.user) throw redirect({ to: "/auth" });
    const { data: appRole } = await supabase
      .from("app_roles")
      .select("role")
      .eq("user_id", data.user.id)
      .maybeSingle();
    const partner = isPartnerRole(appRole?.role);
    const admin = isPlatformAdmin(appRole?.role);
    if (!admin && location.pathname.startsWith("/admin")) {
      throw redirect({ to: "/trade" });
    }
    if (!partner && location.pathname.startsWith("/partner")) {
      throw redirect({ to: admin ? "/admin/kyc" : "/trade" });
    }
    if (
      partner &&
      !location.pathname.startsWith("/partner") &&
      !(admin && location.pathname.startsWith("/admin"))
    ) {
      throw redirect({ to: "/partner" });
    }
    return { user: data.user, partner, admin };
  },
  component: Layout,
});

function Layout() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { partner, admin } = Route.useRouteContext();
  const { accounts, activeAccount, setActiveAccount, data } = useAccount();
  useMarketCatalog(!partner);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem("vantor.sidebar.collapsed") === "1";
    } catch {
      return false;
    }
  });
  const ordersActive = (data?.open?.length ?? 0) > 0 || (data?.pending?.length ?? 0) > 0;
  const signOut = async () => {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  };
  const selectAccount = (id: string) => setActiveAccount(id);
  const toggleSidebar = () => setSidebarCollapsed((current) => !current);
  const immersiveTerminal = !partner && location.pathname === "/trade";

  useEffect(() => {
    document.documentElement.classList.add("dark", "vantor-terminal");
    return () => document.documentElement.classList.remove("dark", "vantor-terminal");
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem("vantor.sidebar.collapsed", sidebarCollapsed ? "1" : "0");
    } catch {
      // Storage may be unavailable; keep the in-memory state.
    }
  }, [sidebarCollapsed]);

  return (
    <div
      className={`min-h-screen bg-background transition-[padding] duration-200 ${
        immersiveTerminal ? "" : sidebarCollapsed ? "xl:pl-20" : "xl:pl-52"
      }`}
    >
      {!immersiveTerminal ? (
        <DesktopSidebar
          accounts={accounts}
          activeAccount={activeAccount}
          onSelect={selectAccount}
          onSignOut={signOut}
          onToggle={toggleSidebar}
          ordersActive={ordersActive}
          collapsed={sidebarCollapsed}
          partner={partner}
          admin={admin}
        />
      ) : null}
      <div className={immersiveTerminal ? "lg:hidden" : undefined}>
        <MobileHeader
          accounts={accounts}
          activeAccount={activeAccount}
          onSelect={selectAccount}
          onSignOut={signOut}
          ordersActive={ordersActive}
          partner={partner}
          admin={admin}
        />
      </div>
      <div className={partner ? "pb-0" : immersiveTerminal ? "pb-20 lg:pb-0" : "pb-20 xl:pb-0"}>
        <Outlet />
      </div>
      {!partner ? (
        <div className={immersiveTerminal ? "lg:hidden" : undefined}>
          <MobileBottomNav ordersActive={ordersActive} />
        </div>
      ) : null}
    </div>
  );
}
