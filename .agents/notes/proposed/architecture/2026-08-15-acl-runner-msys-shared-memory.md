# Agent Note: ACL runner support for MSYS shared memory

Status: proposed

English | [中文](2026-08-15-acl-runner-msys-shared-memory.zh.md)

## Problem

The Windows ACL sandbox cannot host MSYS-family processes (Git Bash, Cygwin). Under `dsh-sandbox-local`'s Windows rung, a spawned `bash.exe` from Git for Windows dies before running any command:

```
bash (…) C:\Program Files\Git\bin\..\usr\bin\bash.exe:
*** fatal error - CreateFileMapping S-1-5-21-…-1000.1, Win32 error 5.
```

The `WRITE_RESTRICTED` token's pass-2 check grants writes only where the restricting-SID intersection allows them, and msys-2.0.dll's startup `CreateFileMapping` (its shared heap/console regions, named after the user SID) is denied. Two aggravating facts from the same spike:

- The crash settles as an ordinary child exit (exit 0 observed), so neither the sandbox's denial signatures nor its runner-failure rules classify it — a confining shell twin would silently "succeed".
- The community workaround plugin resolves this by making `ctx.sandbox.confine` return the original command (fail-open confinement), which this repo's standards reject.

This blocks `dsh-gitbash-sandbox` ([gitbash executor decision](../../implemented/feature/2026-08-15-gitbash-executor.md)) and any other MSYS-based provider under confinement.

## Proposal

Extend the windows-acl runner with an opt-in, fail-closed MSYS mode:

- The runner (which itself runs unrestricted) **pre-creates the named sections MSYS will need, with DACLs that grant the call's restricting SIDs** (logon SID, Everyone keep-alive group, workspace/temp write SIDs) `FILE_MAP_WRITE`, then spawns the child under the restricted token as usual. The child's `OpenFileMapping`/`CreateFileMapping` path then passes the pass-2 check for exactly those objects.
- The section-name vocabulary is derived per MSYS runtime, not guessed: the runner enumerates the expected `\Sessions\…\BaseNamedObjects\` names from the MSYS shared-memory naming scheme (`cyg.dll.*`/`msys-2.0.dll.*` user-SID-derived names) and treats an unrecognized layout as a failure, never as a pass-through.
- The mode is explicit argv (`--allow-msys` or a sandbox-profile flag threaded from the consumer), reported through the existing `enforcement` vocabulary as `'partial'` with the MSYS object-namespace carve-out named in the wrap facts; it never upgrades a wrap to full enforcement.
- Failure semantics stay fail-closed: if pre-creation or a post-spawn liveness probe cannot confirm the child started under the token, the runner exits 127 with its `windows-acl-run:` signature as today — it never retries unrestricted.

An acceptance path exists on both ends: a red test spawning real Git Bash under the confined runner (self-skipping without Git Bash, the gitbash probe) must fail before the change and pass after, and a test asserting the mode stays OFF for non-MSYS argv pins the opt-in.

## Alternatives considered

### Why not lift the write restriction for the whole object namespace?

The restricting-SID list is the enforcement mechanism; adding a blanket SID that covers `\BaseNamedObjects` re-authorizes writes for every object carrying it, which is the Everyone boundary the sandbox already documents as its partial-enforcement limit — widened to all named objects, not just filesystem paths. The per-section pre-grant keeps the carve-out to the objects MSYS actually maps.

### Why not run MSYS processes under a WSL sandbox provider instead?

A `ctx.sandbox` backend that confines by running the workload inside WSL (where bwrap/Landlock apply) is a coherent alternative and may land independently, but it changes the execution world (filesystem mapping, PATH, native-tool reachability) rather than confining the host process; it solves a different consumer contract. It does not remove the need for host-native confinement of MSYS processes.

### Why not detect and reject MSYS argv in the runner (do nothing)?

That converts a silent wrong answer into a loud refusal — worth doing regardless — but leaves the gitbash family permanently unconfined on Windows. This proposal keeps the refusal as the interim behavior while making real confinement reachable.

## Open questions

- Which MSYS versions' section layouts can be enumerated reliably, and whether the runtime tolerates sections created by another process (the cygheap layout may embed creator assumptions).
- Whether the keep-alive group must grow (for example, `ALL APPLICATION PACKAGES` for some object types), and what that costs the documented Everyone boundary.
- Whether the temp/workspace SID grants need object-directory-level accompaniments (`BaseNamedObjects` per-session directory creation) for first-in-session runs.

## Acceptance criteria

- A suite spawning real Git Bash under the confined runner in MSYS mode (self-skipping without Git Bash, the gitbash probe) fails before the change and passes after: the command runs, its file effects stay inside the mode's grants, and external writes are denied with the existing denial signatures.
- A suite asserting the mode stays OFF for argv without the opt-in pins the fail-closed default: an MSYS executable under a plain wrap refuses (runner exits 127 with its `windows-acl-run:` signature) rather than running, restricted or not.
- A suite asserting a pre-creation failure never falls through: an unrecognizable section layout aborts the wrap before the child spawns.
- The wrap facts report `enforcement: 'partial'` with the MSYS object-namespace carve-out named, and no wrap reports full enforcement under this mode.

## Risks

- The MSYS section vocabulary is runtime-derived; a Git for Windows update can change it silently, turning "confined" into "refuses to start" (fail-closed but user-visible) — the enumerated-layout refusal is the mitigation, and the suite against the runner's own installed Git Bash is the early-warning signal.
- Pre-creating sections with write grants to the restricting SIDs widens those objects' write surface to anything running under the same restricting SIDs during the call's lifetime; the carve-out is bounded by the per-call SID list and the section lifetime.
- Deeper coupling: this proposal reaches into MSYS-internal naming, which upstream (Git for Windows/MSYS2) does not guarantee; the open questions above must be answered by experiment before the note moves to implemented.
