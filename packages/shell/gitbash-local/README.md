# @deepseek-ai/dsh-gitbash-local

English | [中文](README.zh.md)

Local Service Provider for the `@deepseek-ai/dsh-shell` executor seam over the [`@deepseek-ai/dsh-subprocess`](../../subprocess/subprocess/README.md) service: `GitbashLocalExecutor` spawns the Git for Windows `bash.exe -c <command>` per call as a managed process through `ctx.subprocess`, and owns everything bash-shaped — command defaulting and caps, timeout/cancel classification, the model-friendly terminal environment, and the model-facing stdout/stderr merge for background reads. Output bounds, spill files, credential scrub, kill escalation, and disposal are the subprocess service's.

The executor resolves `bash.exe` itself: the machine-wide Git install, a per-user install, then PATH entries — excluding everything under `SystemRoot`, because `%SystemRoot%\System32\bash.exe` is the WSL launcher, a different shell that would answer to `bash -c` with Linux semantics. An explicit `bashPath` config is trusted verbatim. On non-Windows hosts resolution falls back to a bare `bash`, where this executor degrades to exactly `dsh-bash-local` behavior; the package targets Windows hosts that want the bash dialect instead of the shipped pwsh stack.

The package root exports the default and named `GitbashLocalExecutor` plugin plus its `Config`; `./src/resolve.ts` exports the dependency-free resolution (`candidateGitbashPaths`, `resolveGitbashPath`, `isGitbashUname`) that the suites and the coverage-gate probe share.

## Config

```yaml
- id: bash
  name: '@deepseek-ai/dsh-gitbash-local'
  config:
    cwd: /path/to/workspace   # default: process.cwd()
    timeoutMs: 120000          # default foreground timeout
    maxTimeoutMs: 600000       # cap for per-call overrides
    maxOutputBytes: 64000      # per-stream in-memory cap; overflow spills to disk
    maxSpillBytes: 67108864    # per-stream full-output spill cap
    graceMs: 3000              # kill escalation and post-exit pipe-drain grace
    bashPath: C:\Git\bin\bash.exe  # default: probed (see above)
```

## Flipping a Windows host to the bash stack

The shipped composition mounts the pwsh stack on Windows (`bash-sandbox`/`tool-bash` disabled on win32, `pwsh-sandbox`/`tool-pwsh` enabled). Both executor families register the same `shell` service, so an incomplete recipe fails loud at load — and exactly one executor may mount. A profile or home `cordis.patch.yml` flips the whole stack:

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

`bash-sandbox` stays disabled as shipped: re-enabling it beside the gitbash row would double-register the `shell` service, and on Windows its confinement wraps MSYS in the ACL runner that kills it at startup. With this flip the permission mode no longer confines shell calls (below) — mount the stack only where that trade is acceptable. `dsh --profile web --dump-config` shows the rows a patch addresses.

## Behavior

- **Spawn per call, no shell state** — every call is a fresh non-login `bash -c` with no rc files.
- **The composition entry is a layer, not the last word** — when a settings provider is composed, this executor registers the capability's [`bash` namespace](../shell/README.md) with the entry above as its base, so a user section in `settings.yaml` layers over it and the next command runs with the new budgets. Values the schema cannot judge (positive and finite, the `graceMs` timer bound) are refused at the write, leaving the running executor on its last good section; without a provider, or after one detaches, the composition entry is what runs.
- **Configured budgets over managed processes** — `resolve()` fills `workdir`/`timeoutMs`/`stdoutMaxBytes` from config, and every spawn hands the service explicit byte caps, spill cap, and `graceMs`. The grace must be positive, finite, and no greater than [`MAX_TIMER_DELAY_MS`](../../util/timeout/README.md). Process termination, post-exit pipe draining, tail retention, and bounded spill files are [`dsh-subprocess-local`](../../subprocess/subprocess-local/README.md) mechanics. A foreground `ShellExecRequest.stdoutMaxBytes` can raise stdout's capture budget for one trusted caller; stderr and background runs still use `maxOutputBytes`.
- **Timeout and cancel classification** — `run()` fuses its config-clamped timeout with the caller's signal through one deadline; only the executor's own timeout reports `timedOut`, an upstream cancel reports `aborted`, and a self-signaled command reports neither.
- **Model-friendly terminal env** — `NO_COLOR=1 TERM=dumb PAGER=cat GIT_PAGER=cat`, the same set `dsh-bash-local` applies; an explicit caller entry still wins. `MSYSTEM` is not injected: `bash.exe` selects its MSYS environment itself (observed `MINGW64` with the variable scrubbed).
- **MSYS dialect facts** — the command string rides as ONE argv element under `-c` (no extra quoting layer); `cwd` is passed in native Windows form while `pwd` reports `/c/...`; MSYS argument path translation applies inside the shell, so a leading `/c` argument a native tool expects is rewritten to `C:\` (`cmd /c` must be spelled `cmd //c`); native Windows tools called from bash may emit CRLF and OEM-code-page bytes while bash's own output is UTF-8/LF.
- **Background processes** — `start()` returns a live `ShellProcess` handle immediately with no timeout, and `readOutput()` merges offset-based stdout/stderr reads into one consuming delta, placing stderr under a `[stderr]` marker when present. A running process belongs to the subprocess service, survives executor reloads, and is killed and joined on service disposal. Job ids, ownership, polling, and notices belong to the generic [`ctx.jobs` runtime](../../jobs/jobs/README.md).

## Model Experience

Indirectly, through `dsh-tool-bash`, which renders this executor's bounded stdout/stderr tails, background-process deltas, spill-file paths, and infrastructure failures.

#### KV Cache effect

No direct invalidation; the named consumer owns any request-prefix changes.

## Known Limitations and Deferred Work

- **Unconfined by itself** — this executor always runs commands with the harness process's authority; deployments needing confinement compose a sandboxing executor, while per-call allow/deny/ask policy belongs on `tools/pre-execute`.
- **No confining twin exists: the Windows ACL sandbox cannot host MSYS** — `dsh-sandbox-local`'s Windows rung spawns children under a `WRITE_RESTRICTED` token, and msys-2.0.dll's startup `CreateFileMapping` is denied there (observed: `*** fatal error - CreateFileMapping S-1-5-21-…-1000.1, Win32 error 5` before any command runs, settling as an ordinary child exit). A `dsh-gitbash-sandbox` requires upstream ACL-runner support for MSYS shared memory; until then this executor pairs with no sandbox backend on Windows.
- **Kill-tree coverage over MSYS descendants is best-effort** — the subprocess service terminates Windows trees with `taskkill /T /F`; the direct bash child and ordinary foreground chains die with it, but MSYS fork chains (backgrounded or subshell children) can outlive the kill and orphan. A Job-Object-based tree kill in `dsh-subprocess-local` is the candidate fix.
- **No persistent shell or PTY** — every call starts a fresh non-login `bash -c`; cwd-only persistence and interactive terminal sessions remain deferred.
- **Windows-targeted, MSYS-specific** — resolution falls back to bare `bash` on other platforms (where it duplicates `dsh-bash-local`); the probe suite additionally requires an MSYS-family `uname -s`, so a WSL-only `bash.exe` never qualifies.
- **A background spawn-failure note is single-delivery** — the subprocess service buffers no output for a process that never ran, so the executor injects `spawn failed: …` into exactly one `readOutput()` delta; a reader that discards that delta cannot recover it.

Scrub-heuristic and spill-retention caveats live with [`dsh-subprocess-local`](../../subprocess/subprocess-local/README.md), which owns those mechanics.
