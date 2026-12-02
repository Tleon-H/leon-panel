export function isHomeEntryHash(hash?: string | null): boolean {
  return !hash || hash === '#' || hash === '#/' || hash.startsWith('#/?')
}

export function prefetchHomeRoute(
  locationLike: { hash?: string | null } | null | undefined,
  loader: () => Promise<unknown>,
): Promise<unknown> | undefined {
  if (!isHomeEntryHash(locationLike?.hash))
    return undefined
  return loader().catch(() => undefined)
}
