import type { Cell } from "./model"

export type Sheet = { name: string; columns: string[]; rows: Cell[][] }
export type Mode = "append" | "replace" | "upsert"
export type Quality = { input: number; valid: number; rejected: number; empty: number }
export type SourceInfo = {
  headers: string[]
  watermark: string
  batches: string[]
  refreshed: number
  quality: Quality
  postgres?: string
}
export type RevisionPreview = {
  id: string
  version: number
  name: string
  author: string
  action: string
  approval: boolean
  summary: string[]
  trials: { label: string; before?: number; after?: number; unit: string; previousUnit?: string }[]
  affected: string[]
  quality?: Quality
  fingerprint?: string
}
export type History = {
  versions: {
    version: number
    time: number
    author: string
    action: string
    summary: string[]
    reviewer: string
    spec: string
  }[]
  proposals: RevisionPreview[]
  canApprove: boolean
  postgres: boolean
  failure?: { message: string; time: number }
}
export type ColumnInfo = { name: string; type: string }
