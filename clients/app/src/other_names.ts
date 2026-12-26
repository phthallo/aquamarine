// The other names in a record's data, which the API may hold blank.
export function otherNamesOf(data: Record<string, unknown> | null | undefined): string[] {
  const names = data?.other_names;
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string" && !!name.trim()) : [];
}
