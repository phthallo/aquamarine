export interface PreferenceField {
  key: string;
  label: string;
  type: "segment" | "select" | "accent" | "timezone" | "time" | "number" | "check" | "checks" | "text" | "css";
  options?: [string, string][];
  letters?: boolean;
  hint?: string;
  min?: number;
  max?: number;
  unit?: string;
}

export interface PreferenceGroup {
  name: string;
  fields: PreferenceField[];
}

export const ACCENTS: [string, string][];
export const PREFERENCE_GROUPS: PreferenceGroup[];
export function timezoneOptions(current?: string): [string, string][];
