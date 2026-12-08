# Build and verification

Initialize records what the generator ran. Maintain this repository-owned file by PR (medium floor under `docs/agents/`). Builder runs and checks these procedures. Planner uses them for ticket Verification.

## Commands

There is no runnable product yet.

At Initialize (governance model version 8) the repository held only `README.md`, `AGENTS.md`, a root `CLAUDE.md` and `.gitignore`. No manifest or document listed a build or test command, so the generator ran none. The first PR that adds a runnable product records its working run and check commands here, following [Product smoke](after-merge.md#product-smoke).

## CI

The only workflows are the generator's governance workflows; there is no product build or test CI.

| Workflow | Job | Trigger | Covers |
| --- | --- | --- | --- |
| `governance-gate` | `governance-gate` | `pull_request_target` on PRs to `main` (opened, edited, synchronize, reopened) | PR governance inputs; no Verification command |
| `merge-watch` | `merge-watch` | push to `main`; completed workflow runs on `main` | Miss records after merge; not a PR check |

Required checks: the fixed `governance-gate` check only; the record confirms no additional required check. The gate first applies on the PR after the Initialize PR.

## Actions secrets

CI uses no Actions secret.

For the owner action follow `AGENTS.md`, Secrets. Use the ticket fields from `planner.md`, Tickets.
