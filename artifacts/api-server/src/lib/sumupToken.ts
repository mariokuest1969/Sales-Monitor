// In-memory token store for SumUp OAuth tokens (survives server restarts via re-auth)
export interface SumupToken {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // unix ms
  merchantCode: string;
  merchantName: string;
}

let stored: SumupToken | null = null;

export function saveToken(token: SumupToken): void {
  stored = token;
}

export function getToken(): SumupToken | null {
  return stored;
}

export function clearToken(): void {
  stored = null;
}

export function isTokenValid(): boolean {
  if (!stored) return false;
  return Date.now() < stored.expiresAt - 60_000;
}
