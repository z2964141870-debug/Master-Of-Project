import { z } from 'zod'

const id = z.string().regex(/^review_[a-f0-9]{32}$/)
const label = z.string().regex(/^[\p{L}\d_.-]{1,100}$/u)
const count = z.number().int().nonnegative()
const part = z.string().min(1).max(262144)
const snapshot = z.object({
  version: label, registryPath: z.string().regex(/^evidence\/phase-\d+-reconciliation-v\d+\.json$/),
  previewPath: z.string().regex(/^evidence\/trial-\d+-v\d+\/preview\.json$/),
  registry: part, preview: part, task: part, receipt: part
}).strict()

// This interface is only available through the trusted native bridge.
// No path, executable, server address or approval is accepted from the UI.
export const localReviewSchema = z.object({
  host: label, caretaker: label, head: id.nullable(), active: id.nullable(), pending: id.nullable(),
  target: id.nullable(), canWithdraw: z.boolean(), snapshot: snapshot.nullable(),
  decisions: z.array(z.object({
    at: z.string(), revision: id, version: z.string(), reason: z.string(),
    action: z.enum(['approve', 'return', 'rollback', 'withdraw'])
  }).strict()),
  changes: z.object({
    added: count, removed: count, changed: count, unchanged: count,
    rows: z.array(z.object({ path: z.string(), fields: z.array(z.string()), before: z.string(), after: z.string() }))
  }).strict().nullable()
}).strict().refine(r => !(r.active && !r.snapshot) && !(r.target && r.canWithdraw) &&
  (!(r.target || r.canWithdraw) || !!r.active && !r.pending))

export type LocalReview = z.infer<typeof localReviewSchema>
