import { AppSidebar } from "@/app/_components/product/AppSidebar";
import { UpdateBanner } from "@/app/_components/product/UpdateBanner";

/** Authenticated app shell (middleware gates every route in this group). */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="app-shell">
      <AppSidebar />
      <main className="app-main" id="main" tabIndex={-1}>
        <UpdateBanner />
        {children}
      </main>
    </div>
  );
}
