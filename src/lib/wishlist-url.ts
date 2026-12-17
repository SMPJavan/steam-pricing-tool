// Last wishlist URL (with its filter query) per profile, for the current tab, so the game page's
// "Back to wishlist" link restores the same filters as the browser Back button.

const key = (steamId: string) => `spt:wishlistUrl:${steamId}`;

export function saveWishlistUrl(steamId: string, url: string): void {
  try {
    sessionStorage.setItem(key(steamId), url);
  } catch {
    // storage unavailable: back link falls back to the unfiltered wishlist
  }
}

export function readWishlistUrl(steamId: string): string | null {
  try {
    const url = sessionStorage.getItem(key(steamId));
    // Only trust same-profile wishlist paths.
    return url?.startsWith(`/u/${steamId}`) ? url : null;
  } catch {
    return null;
  }
}
