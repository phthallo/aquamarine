// The workspace's currency, guessed from its time zone's region, else this
// device's region, else US dollars. Extensions read it through
// `workspace.info()` (extensions/host.ts).

const REGION_CURRENCY: Record<string, string> = {
  US: "USD", AU: "AUD", GB: "GBP", CA: "CAD", NZ: "NZD", IN: "INR", JP: "JPY", CN: "CNY", KR: "KRW", CH: "CHF",
  SE: "SEK", NO: "NOK", DK: "DKK", PL: "PLN", CZ: "CZK", HU: "HUF", BR: "BRL", MX: "MXN", ZA: "ZAR", SG: "SGD", HK: "HKD",
  IL: "ILS", TR: "TRY", ID: "IDR", PH: "PHP", TH: "THB", MY: "MYR", AR: "ARS", CL: "CLP", CO: "COP"
};
const EURO = new Set(["AT", "BE", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK"]);
// The region of a time zone, for the regions above. Every Australia/ zone is AU.
const ZONE_REGION: Record<string, string> = {
  "America/New_York": "US", "America/Chicago": "US", "America/Denver": "US", "America/Los_Angeles": "US", "America/Phoenix": "US",
  "America/Anchorage": "US", "Pacific/Honolulu": "US", "America/Toronto": "CA", "America/Vancouver": "CA", "America/Edmonton": "CA",
  "America/Winnipeg": "CA", "America/Halifax": "CA", "America/St_Johns": "CA", "America/Regina": "CA", "Pacific/Auckland": "NZ",
  "Pacific/Chatham": "NZ", "Europe/London": "GB", "Europe/Dublin": "IE", "Europe/Berlin": "DE", "Europe/Paris": "FR",
  "Europe/Madrid": "ES", "Europe/Rome": "IT", "Europe/Amsterdam": "NL", "Europe/Brussels": "BE", "Europe/Vienna": "AT",
  "Europe/Lisbon": "PT", "Europe/Helsinki": "FI", "Europe/Athens": "GR", "Europe/Zurich": "CH", "Europe/Stockholm": "SE",
  "Europe/Oslo": "NO", "Europe/Copenhagen": "DK", "Europe/Warsaw": "PL", "Europe/Prague": "CZ", "Europe/Budapest": "HU",
  "Europe/Istanbul": "TR", "Asia/Tokyo": "JP", "Asia/Shanghai": "CN", "Asia/Seoul": "KR", "Asia/Singapore": "SG",
  "Asia/Hong_Kong": "HK", "Asia/Kolkata": "IN", "Asia/Calcutta": "IN", "Asia/Jerusalem": "IL", "Asia/Jakarta": "ID",
  "Asia/Manila": "PH", "Asia/Bangkok": "TH", "Asia/Kuala_Lumpur": "MY", "America/Sao_Paulo": "BR", "America/Mexico_City": "MX",
  "America/Argentina/Buenos_Aires": "AR", "America/Santiago": "CL", "America/Bogota": "CO", "Africa/Johannesburg": "ZA"
};

const regionCurrency = (region: string | undefined) => (region == null ? undefined : EURO.has(region) ? "EUR" : REGION_CURRENCY[region]);

export function workspaceCurrency(zone: string | null | undefined): string {
  const fromZone = regionCurrency(zone?.startsWith("Australia/") ? "AU" : zone ? ZONE_REGION[zone] : undefined);
  if (fromZone) return fromZone;
  try {
    return regionCurrency(new Intl.Locale(new Intl.NumberFormat().resolvedOptions().locale).maximize().region) || "USD";
  } catch {
    return "USD";
  }
}
