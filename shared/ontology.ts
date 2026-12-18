import type { Model, Relation } from "./model"
export type ProofLink = {
  from: string
  field: string
  to: string
  key: string
  source: string
  target: string
  matched: number
  empty: number
  unique: number
}

export type ProofMetric = {
  id: string
  label: string
  aliases: string[]
  formula: string
  unit: string
  origin: string
  rule: string
  description?: string
}

export type ProofPath = {
  from: string
  to: string
  links: ProofLink[]
  fields: { label: string; ref: string; usage: "分组" | "筛选" | "时间" | "可选维度" | "实体字段" }[]
}

export type DependencyProof = {
  source: string
  target: string
  scope: string
  matched: number
  empty: number
  distinct: number
  conflicts: number
  status: "supported" | "conflict" | "incomplete"
  // Pre-existing conversation snapshots only include the forward counts.
  audit?: {
    sourceRef: string
    targetRef: string
    reverseConflicts: number
    reverseDistinct: number
    missingSource: number
    missingTarget: number
    missingBoth: number
    conflictRows: number
    examples: { first: number; second: number; rows: number }[]
  }
}
export type OntologyEvidence = {
  dependency?: DependencyProof
  hierarchy?: {
    status: DependencyProof["status"]
    steps: DependencyProof[]
    endpoints: DependencyProof
  }
  kind: "analysis" | "explanation"
  title: string
  summary: string
  metrics: ProofMetric[]
  paths: ProofPath[]
  notes: string[]
}

// Build routes for one metric root. A second arrival at any table is
// either a cycle or two distinct joins. Neither has a canonical meaning.
export function relationPaths(model: Model, from: string) {
  const paths = new Map<string, Relation[]>([[from, []]])
  for (const [table, path] of paths) {
    for (const edge of model.relations.filter((edge) => edge.from === table)) {
      if (paths.has(edge.to))
        throw new Error(`/relationships 从 ${from} 到 ${edge.to} 存在循环或多条路径，没有唯一的多对一关联路径。`)
      paths.set(edge.to, [...path, edge])
    }
  }
  return paths
}
