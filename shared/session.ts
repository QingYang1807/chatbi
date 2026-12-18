export type Role = "owner" | "editor" | "viewer"

export type Space = {
  id: string
  name: string
  kind: "personal" | "team"
  role: Role
}

export type Session = {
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
