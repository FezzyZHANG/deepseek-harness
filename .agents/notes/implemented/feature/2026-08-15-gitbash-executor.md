# Agent Note: Git for Windows bash executor

Status: implemented

English | [中文](2026-08-15-gitbash-executor.zh.md)

## Problem

Windows hosts default to the pwsh stack, and the documented escape hatch for hosts that want the bash dialect — "override the shipped rows… with WSL/Git-Bash on PATH" ([Windows pwsh default](2026-08-01-windows-pwsh-default.md)) — had no real executor behind it. Re-enabling `bash-sandbox`/`tool-bash` on Windows means spawning `bash` with the hardcoded argv of `dsh-bash-local`, where bare-`bash` resolution is a trap: `%SystemRoot%\System32\bash.exe` is the WSL launcher, a different shell that answers `bash -c` with Linux semantics and a Linux filesystem view, silently. Community Windows pain concentrated on the pwsh dialect (no command state, Bash-syntax translation gaps), and the community workaround plugins run Git Bash outside the seam.

Two facts discovered by spike and recorded here because they shape the design:

- **The Windows ACL sandbox cannot host MSYS processes.** Under `dsh-sandbox-local`'s Windows rung, msys-2.0.dll dies at startup: `*** fatal error - CreateFileMapping S-1-5-21-…-1000.1, Win32 error 5` — the restricted token denies the MSYS runtime's shared-memory setup before any command runs, and the crash settles as an ordinary child exit (exit 0 observed), so denial classification could not catch it either. A confining twin therefore requires upstream ACL-runner work ([proposal](../../proposed/architecture/2026-08-15-acl-runner-msys-shared-memory.md)).
- **`taskkill /T` coverage over MSYS descendants is best-effort.** The direct bash child and ordinary foreground chains die with the tree kill, but MSYS fork chains (backgrounded or subshell children) can outlive it and orphan.

## Decision

One new package under `packages/shell/`:

- **`@deepseek-ai/dsh-gitbash-local`** — a local implementation of the `ctx.shell` executor seam over `ctx.subprocess`, mirroring `dsh-pwsh-local` call-for-call (whose discovery/config structure it borrows) while keeping `dsh-bash-local`'s argv shape and environment set:

  - **Executable resolution** (`src/resolve.ts`, dependency-free so the coverage-gate probe shares the exact definition): explicit `bashPath` trusted verbatim, then on win32 the machine-wide Git install, a per-user install, and PATH entries (quotes stripped) — **excluding every entry under `SystemRoot`**, because `System32\bash.exe` is the WSL launcher; else a bare `bash` for PATH resolution (on non-Windows hosts the executor degrades to exactly `dsh-bash-local` behavior). The suites' skip probe additionally requires an MSYS-family `uname -s` (`MINGW*|MSYS*|CYGWIN*`, the `isGitbashUname` discriminator), so a WSL-only `bash.exe` never qualifies as Git Bash anywhere.
  - **argv = `[bashPath, '-c', command]`** — byte-identical shape to `dsh-bash-local`, so `dsh-tool-bash` binds unchanged: the model-visible surface (schema, prompt section, markers) is the existing bash dialect, and no tool package ships.
  - **`ENV_OVERRIDES` identical to `dsh-bash-local`** (`NO_COLOR TERM=dumb PAGER=cat GIT_PAGER=cat`); `MSYSTEM` deliberately NOT injected — bash.exe selects its MSYS environment itself (observed `MINGW64` with the variable scrubbed from the environment).
  - **MSYS dialect facts documented in the package README**: `cwd` passed in native Windows form while `pwd` reports `/c/...`; MSYS argument path translation (a leading `/c` argument becomes `C:\`, so `cmd /c` must be spelled `cmd //c`); native Windows tools may emit CRLF and OEM-code-page bytes while bash's own output is UTF-8/LF.
  - **The `runArgv`/`startArgv`/`onProcessDone` subclass hooks stay**, so a future confining twin can wrap the argv without touching this package again.

Wiring ships without switching any default (the pwsh precedent): a `tsconfig.host.json` project, `apps/cli` and `examples` workspace dependencies (so profile recipes and the loader fixture resolve the bare name), a vitest coverage probe exemption active exactly when the suites skip (Git-Bash-less hosts; the probe runs the suites' own resolution plus the uname discriminator), and the flip recipe — disable `pwsh-sandbox`/`tool-pwsh`, re-enable `tool-bash`, and insert the gitbash row as the one `shell` provider (`bash-sandbox` stays disabled: beside the gitbash row it would double-register the service, and its Windows confinement wraps MSYS in the ACL runner that kills it at startup) — documented in the package README against `dsh --profile web --dump-config`.

Coverage: pure resolution/discriminator/spawn-construction suites run on every platform; the real-process suites (run/start/lifecycle ownership over the real Git Bash) self-skip without one, with the shared-probe exemption carrying the per-file 100% gate on Git-Bash-less hosts. The REAL-composition tier is a loader smoke that boots `examples/acp-agent/tests/fixtures/shell/tool-gitbash/cordis.yml` through the app/boot path and executes real foreground and background bash calls through the tool registry.

## Alternatives considered

**Extend `dsh-bash-local` with a Windows mode.** Rejected for the same reason as the pwsh twin: the executor's identity is the shell it spawns. A Windows mode would bolt discovery, the WSL-launcher trap, and MSYS dialect facts onto a package whose README contract says "POSIX-only".

**Add a dialect parameter to `dsh-tool-bash`.** Not needed: Git Bash IS the bash dialect, so the existing tool binds unchanged by composition — the argv-shape parity is the whole point.

**Ship a `dsh-gitbash-sandbox` twin now.** Rejected: the spike above shows the ACL restricted-token runner kills msys-2.0.dll at startup and the crash masquerades as an ordinary exit. A confining twin that "works" by disabling confinement (the community plugin's approach) fails closed by this repo's standards; the prerequisite is the [ACL-runner proposal](../../proposed/architecture/2026-08-15-acl-runner-msys-shared-memory.md).

**Wire gitbash rows into the shipped base bundle.** Rejected: that is a roster decision on top of a capability PR, exactly as the pwsh change shipped its wiring points without switching defaults; until a confining twin exists the flip also trades away the pwsh sandbox's partial confinement, which belongs to the user's patch, not a shipped default.

## Consequences

- A Windows host can flip to the bash dialect with one profile patch against documented row ids; both families register the same `shell` service, so an incomplete recipe still fails loud at load.
- Until the confining twin exists, every gitbash-mounted composition runs unconfined; the README states the trade next to the flip recipe.
- MSYS descendants may outlive a kill (`taskkill /T` walks NT parentage; MSYS fork chains can break it). The direct child and foreground chains are covered; a Job-Object-based tree kill in `dsh-subprocess-local` is the candidate fix and is recorded in the README's limitations.
- The vitest Windows exclusion list is untouched: the gitbash suites are not bash-requiring in the `windowsUnsupportedPackages` sense — they carry their own probe, so they run natively on Windows hosts with Git and skip elsewhere.
- `apps/cli` and `examples` gain one workspace dependency each without mounting the plugin; the composition decision stays with a future roster change.
