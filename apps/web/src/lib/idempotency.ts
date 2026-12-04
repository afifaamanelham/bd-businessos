/** Keep the sale key until the cart changes, then mint a new one. */
export function nextSaleKey(
  previousSignature: string,
  nextSignature: string,
  currentKey: string,
  makeKey: () => string,
): { signature: string; key: string } {
  if (previousSignature === nextSignature) {
    return { signature: previousSignature, key: currentKey };
  }
  return { signature: nextSignature, key: makeKey() };
}
