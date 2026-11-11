// Shared by the server route and client navigation.
export const SETTINGS_TABS = [
  { key: "accounts", label: "Accounts" },
  { key: "sources", label: "Data sources" },
  { key: "sending", label: "Sending" },
  { key: "limits", label: "Daily limits" },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["key"];
