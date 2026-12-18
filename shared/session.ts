export type Role = "owner" | "editor" | "viewer"

export type Space = {
  id: string
  name: string
  kind: "personal" | "team"
  role: Role
  revision?: string
  restricted?: boolean
}

export type Session = {
  provider?: "qingyang"
  user: { id: string; name: string; email: string | null; guest: boolean }
  space: Space
  spaces: Space[]
}

export type Member = {
  id: string
  name: string
  role: Role
}

export type AuditEvent = {
  id: number
  name: string
  action: string
  detail: string
  at: number
}

export type PilotUsage = {
  plan: "free" | "team" | "cancelled"
  source: string
  sequence: number
  limit: number
  used: number
  pending: number
  failed: number
  remaining: number
  period: string
  nearLimit: boolean
  first: number
  firstSuccess: number
  p50: number | null
  p95: number | null
  knownCosts: number
  costMicros: number
  correction: number
  reuse: number
  sandbox: boolean
}
