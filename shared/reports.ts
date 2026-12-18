import type { Card } from "./app"
export type Frequency = "daily" | "weekly"
export type Subscription = {
  id: string
  pin: string
  frequency: Frequency
  zone: string
  next: number
  paused: number
}
export type Report = {
  id: string
  subscription: string
  scheduled: number
  started: number
  finished: number
  attempt: number
  status: "done" | "failed"
  error?: string
  card?: Card
}
export type Inbox = { subscriptions: Subscription[]; reports: Report[] }
