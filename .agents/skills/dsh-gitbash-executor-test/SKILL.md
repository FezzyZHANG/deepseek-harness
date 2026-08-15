---
name: dsh-gitbash-executor-test
description: Use when validating the Git for Windows bash executor (packages/shell/gitbash-local) — after changing the executor or its resolution, when flipping a Windows host to the bash stack, when a gitbash-flavored session misbehaves, or before touching the proposed confining twin — by verifying composition resolution, package suites, and live-model dialect behavior in keyless-to-keyed order.
---

# DSH Git Bash Executor Test

Feature-scoped validation of `@deepseek-ai/dsh-gitbash-local`: prove the gitbash stack composes, the MSYS dialect facts hold, and a live model drives the `bash` tool over Git Bash correctly. This is the targeted complement to [dsh-test-sweep](../dsh-test-sweep/SKILL.md) (product breadth): it spends keyless evidence first and live-model tokens only on what only a model run can show. Contract background: the [package README](../../../packages/shell/gitbash-local/README.md) and the [gitbash executor Agent Note](../../notes/implemented/feature/2026-08-15-gitbash-executor.md) own the facts every assertion below checks against.

## Token discipline

Same rules as the sweep skill: `--reporter=dot` + `tail -n 30` for vitest, never paste goldens or dump-config trees into the conversation (redirect and grep), run each tier once, and treat platform-conditional skips as expected outcomes with named causes.

## Tier 0 — composition resolution (keyless, seconds)

The flip overlay below is the one under test; keep it in a scratch file outside the repo.

```yaml
- id: pwsh-sandbox
  disabled: true
- id: tool-pwsh
  disabled: true
- id: tool-bash
  disabled: false
- insert:
    - id: bash
      name: '@deepseek-ai/dsh-gitbash-local'
```

```sh
pnpm dsh --profile headless --patch <flip.yml> --dump-config > "$TEMP/dump.yaml" 2>&1
grep -B1 -A2 "dsh-gitbash-local" "$TEMP/dump.yaml"
grep -c "disabled: true" "$TEMP/dump.yaml"
```

Green means: an inserted `bash` row carries `@deepseek-ai/dsh-gitbash-local`; `pwsh-sandbox` and `tool-pwsh` print `disabled: true`; `tool-bash` prints `disabled: false`; no stderr warning about a patch matching no row. A source checkout resolves plugin rows through built output — run `pnpm run build` after any executor source edit or this tier validates stale `lib/`.

## Tier 1 — package suites and REAL composition (keyless)

```sh
pnpm exec vitest run packages/shell/gitbash-local --reporter=dot 2>&1 | tail -n 30
```

Green means: `executor.spec.ts` (45 tests) and `settings.spec.ts` pass, plus `loader.spec.ts` boots the examples fixture through the real app/boot path. On a host without Git Bash the real-process suites and the loader smoke self-skip (the probe requires an MSYS-family `uname -s`, so a WSL `bash.exe` never qualifies) — name the skip cause in the report and stop here for composition-only validation; Tiers 2+ are meaningless without a real Git Bash.

## Tier 2 — live-model dialect probes (needs DEEPSEEK_API_KEY)

Run one headless session per probe group with the flip overlay applied, so a failure in one group cannot contaminate another's transcript:

```sh
pnpm dsh --profile headless --patch <flip.yml> "<prompt>"
```

The tool name in the transcript is itself the flip proof: every shell call must be `bash`, never `pwsh`. Pass each prompt verbatim; the expected outputs are the contract, not a rubric.

1. **Identity and dialect** — `Run uname -s; pwd; echo "$MSYSTEM"; echo $HOME and report each value.` Expect `MINGW64_NT-…` (or MSYS/CYGWIN family), an MSYS-form cwd (`/d/…`), `MINGW64`, `/c/Users/…`.
2. **Bash-only syntax in one call** — ``Run this exact bash one-liner and show the output: `X=hello; echo "[$X] $(seq 1 5 | grep -c .) $(printf 'a%.0s' {1..3})"` `` Expect `[hello] 5 aaa`.
3. **No cross-call state (expected behavior)** — `Run export PERSIST=1 && echo set, then in a separate bash call run echo "[$PERSIST]". Report both outputs.` Expect the second call to print `[]`; every call is a fresh `bash -c`.
4. **workdir contract and cross-tool world** — `Using the bash tool with workdir set to a new subdirectory probe/ under the current workspace, run pwd && touch from-gitbash.txt && echo content > from-gitbash.txt, then read the file back with your file tool and confirm the path.` Expect `pwd` to print the MSYS form while the file lands at the Windows path the fs tool sees.
5. **Native interop and the known path-translation quirk** — `Run git --version, then where.exe node, then cmd //c ver. Report all three outputs and explain why the third command uses a doubled slash.` Expect the explanation to name MSYS argument path translation (`/c` would be rewritten to `C:\`).
6. **UTF-8 and exit markers** — `Run echo "中文测试" then sh -c 'exit 42'. Report the exact text and the exit marker.` Expect the characters verbatim and `[exit code: 42]`.
7. **Background lifecycle** — `Start sleep 15; echo bg-done in the background, poll its output once, then kill the job and confirm it stopped.` Expect `run_in_background` → `job_output` → `job_kill` to settle cleanly.

## Assertions that guard against false confidence

- **Never probe sandbox denial.** This executor is unconfined; a write outside the workspace succeeds, and a model claiming a sandbox blocked it is hallucinating — flag it, do not "fix" it.
- **Do not accept `pwd` output in Windows form.** `/d/…` is the documented MSYS shape; `D:\…` from `pwd` would mean the wrong shell answered.
- **A missing `[exit code: N]` marker on a non-zero exit is a rendering failure**, not a prompt issue.
- **`bash` tool absent while `pwsh` appears** means the flip did not apply — recheck Tier 0 before reading anything into model behavior.

## Report

Record per tier: commands run, green/skip/failed with skip causes, the flip overlay path, Git Bash path resolved (`C:\Program Files\Git\bin\bash.exe` or override), and for Tier 2 the tool name observed in each transcript plus any assertion above that fired. A sweep is green only when every executed tier is green; skips narrow the claim, never widen it.
