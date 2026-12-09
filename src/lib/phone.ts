export function normalizeBangladeshPhone(input: string): string | null {
  const compact = input.trim().replace(/[\s()-]/g, "");
  if (!compact) return null;

  let national = compact;
  if (national.startsWith("+880")) national = `0${national.slice(4)}`;
  else if (national.startsWith("880")) national = `0${national.slice(3)}`;

  return /^01[3-9]\d{8}$/.test(national) ? national : null;
}
