import { SettingsView } from "@/components/settings";
import { loadSettingsData } from "@/lib/queries";
import { SETTINGS_TABS, type SettingsTab } from "@/lib/settings-tabs";

export const metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string; gmail?: string; reason?: string }> }) {
  const [data, { tab, ...notice }] = await Promise.all([loadSettingsData(), searchParams]);
  // Accounts is first, and where coming back from Gmail's consent screen lands.
  const chosen: SettingsTab = SETTINGS_TABS.find((item) => item.key === tab)?.key ?? "accounts";
  return <SettingsView data={data} tab={chosen} notice={notice} />;
}
