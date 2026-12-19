import z from "zod"

// Git repositories use either SHA-1 or SHA-256 (Secure Hash Algorithm) object identifiers.
export const GitObjectIDSchema = z.union([
  z.string().regex(/^[0-9a-f]{40}$/),
  z.string().regex(/^[0-9a-f]{64}$/),
])
