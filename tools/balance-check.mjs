import { resolveAccounts } from "./gate-credentials.mjs"
import { balance } from "../lib/zcode.mjs"
const { accounts } = resolveAccounts()
const a = accounts.find((x) => x.kind === "jwt")
const v = await balance(a.token, a.device || undefined)
console.log("full:", JSON.stringify(v).slice(0, 1200))
console.log("held plans:", JSON.stringify((v?.plans ?? []).map((p) => p.plan)))
console.log("activities:", JSON.stringify((v?.activities ?? []).map((d) => ({ plans: d.plans, grants: d.grant_units ?? null }))))
