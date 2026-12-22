import Dashboard from "@/components/Dashboard";

export default async function AppPage({
  searchParams,
}: {
  searchParams: Promise<{ vault?: string | string[] }>;
}) {
  const params = await searchParams;
  const vaultParam = typeof params.vault === "string" ? params.vault : null;
  return <Dashboard vaultParam={vaultParam} />;
}
