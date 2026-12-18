import type { Answer, Model } from "./model"

export type Dataset = {
  id: string
  version: number
  updated: number
  model: Model
  counts: Record<string, number>
}
export type Thread = { id: string; title: string; updated: number; dataset: string }
export type Entry = { id: string; question: string; answer: Answer; version: number; created: number }
export type Card = Entry & { dataset: string; name: string }
export type Workspace = {
  sources: { id: string; name: string; version: number; updated: number; size: number }[]
  threads: Thread[]
  board: Card[]
  engine: string
}
export type Result = { thread: string | null; item: Entry }
