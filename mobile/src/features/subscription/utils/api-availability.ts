/** A member route that is not deployed yet answers 404 (unknown route) or 501; anything else is a real failure. */
export function isNotDeployed(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return status === 404 || status === 501;
}
