// Only normalized, public identifiers and dates cross the data provider boundary.
export type PublicQuery = {
  provider: string
  indicator: string
  entities: string[]
  start: string
  end: string
  recent?: number
  label: string
  unit: string
}
export type PublicPoint = { date: string; value: number }
export type PublicData = {
  series: { label: string; points: PublicPoint[] }[]
  sources: {
    name: string
    url: string
    note?: string
    category?: string
    market?: string
    example?: string
    access?: string
  }[]
  note?: string
}
export type PublicResult = PublicData & {
  query: PublicQuery
  fetchedAt: number
  insights: string[]
  cached?: boolean
  sourceNote?: string
}
export type GetJson = (url: string) => Promise<unknown>
