/** Turn a taka amount typed by a person into integer poisha. */
export function takaToPoisha(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [taka, fraction = ''] = trimmed.split('.');
  return Number(taka) * 100 + Number(fraction.padEnd(2, '0'));
}

export function poishaToTakaInput(poisha: number): string {
  const taka = Math.floor(poisha / 100);
  const fraction = poisha % 100;
  if (fraction === 0) return String(taka);
  return `${taka}.${String(fraction).padStart(2, '0')}`;
}
