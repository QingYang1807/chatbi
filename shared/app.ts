import type { Answer, Model, Metric, Provider } from "./model"

export type Dataset = {
  id: string
  version: number
  updated: number
  model: Model
  through?: string
  derived?: Metric[]
  counts: Record<string, number>
}
export type Thread = { id: string; title: string; updated: number; dataset: string }
export type Entry = {
  parent?: string | null
  status?: "complete"
  id: string
  question: string
  answer: Answer
  version: number
  created: number
}
export type Card = Entry & { dataset: string; name: string; live?: boolean; refreshed?: number }
export type Workspace = {
  sources: { id: string; name: string; version: number; updated: number; size: number }[]
  threads: Thread[]
  board: Card[]
  engine: string
  providers?: Provider[]
  publicSearch?: boolean
  directorySearch?: boolean
  canEnableSearch?: boolean
}
export type Result = { thread: string | null; item: Entry }

export type ConversationNode = { id: string; parent: string | null; question: string; version: number }
export type Conversation = { nodes: ConversationNode[]; trail: Entry[] }
