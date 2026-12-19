import type { Database } from "bun:sqlite"
import type { Actor } from "../tenancy"
import { budgetUsage } from "../budget"

export function configureSearch(db: Database) {
  db.run(
    "CREATE TABLE IF NOT EXISTS public_policy(space TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE, enabled INTEGER NOT NULL)",
  )
}

export function searchAccess(db: Database, actor: Actor) {
  const canEnableSearch = Bun.env.CHATBI_PUBLIC_SEARCH !== "0"
  const publicSearch =
    canEnableSearch &&
    db.query<{ enabled: number }, [string]>("SELECT enabled FROM public_policy WHERE space=?").get(actor.spaceId)
      ?.enabled !== 0
  const directorySearch =
    publicSearch &&
    actor.role === "owner" &&
    !actor.guest &&
    !!Bun.env.CHATBI_DIRECTORY_SOCKET &&
    budgetUsage(actor.spaceId, db).limits.allowRemote
  return { canEnableSearch: canEnableSearch && actor.role === "owner", publicSearch, directorySearch }
}
