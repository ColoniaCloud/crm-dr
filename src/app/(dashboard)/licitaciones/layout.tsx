import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { canSeeTenders } from "@/lib/tenders/access";

/** Licitaciones: solo SUPERADMIN. La API ya responde 403; esto evita una pantalla rota. */
export default async function LicitacionesLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!canSeeTenders(session?.user?.role)) redirect("/");
  return <>{children}</>;
}
