/**
 * Git for Windows bash executable resolution, dependency-free so non-package
 * consumers (the repository's coverage-gate probe in `vitest.config.ts` and the
 * suites' skip probe) can share the ONE resolution definition with the
 * executor — a probe that resolved differently from the code under test could
 * exempt a file whose suites actually run.
 *
 * @module @deepseek-ai/dsh-gitbash-local/resolve
 */

import { lstatSync } from 'node:fs'
import { join, sep } from 'node:path'

/**
 * Well-known Git for Windows install locations plus PATH entries, machine-wide
 * installs first. Explicitly parameterized (env) so resolution is a pure
 * function of its inputs on every platform.
 * @param env - the environment to probe; defaults to the process environment.
 * @returns candidate `bash.exe` executable paths in resolution order.
 */
export function candidateGitbashPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const programFiles = env.ProgramFiles ?? 'C:\\Program Files'
  const programFilesX86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
  const systemRoot = env.SystemRoot ?? 'C:\\Windows'
  const candidates = [
    join(programFiles, 'Git', 'bin', 'bash.exe'),
    // A per-user install lives under LOCALAPPDATA; the variable exists only in
    // interactive sessions, so it contributes a candidate when present.
    ...env.LOCALAPPDATA !== undefined ? [join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe')] : [],
    join(programFilesX86, 'Git', 'bin', 'bash.exe'),
  ]
  // Scoop/choco shims and user-added locations live on PATH; entries may carry
  // surrounding quotes from `setx`-style definitions. Every entry under
  // SystemRoot is excluded: `%SystemRoot%\System32\bash.exe` is the WSL
  // launcher, which runs the default Linux distribution — a different shell
  // that would silently answer to `bash -c` with Linux semantics.
  const systemRootLower = systemRoot.toLowerCase()
  for (const entry of (env.PATH ?? '').split(';')) {
    const trimmed = entry.trim().replace(/^"|"$/g, '')
    if (trimmed.length === 0) continue
    const trimmedLower = trimmed.toLowerCase()
    if (trimmedLower === systemRootLower || trimmedLower.startsWith(`${systemRootLower}${sep}`)) continue
    candidates.push(join(trimmed, 'bash.exe'))
  }
  return candidates
}

/**
 * Whether a candidate can be spawned. lstat opens the entry itself instead of
 * following reparse points, so it sees app execution aliases and symlinked
 * shims where stat hits the target's ACL; Node reports those aliases as a
 * symlink on current releases and as a plain file on older ones, and
 * CreateProcess resolves either shape. A real directory never matches.
 */
function candidateExists(candidate: string): boolean {
  try {
    const stat = lstatSync(candidate)
    return stat.isFile() || stat.isSymbolicLink()
  } catch {
    // ENOENT (the candidate vanished between listing and probing) is the only
    // expected failure; any other error names an unspawnable path, so false is
    // the safe answer for it too.
    return false
  }
}

/**
 * Whether a `uname -s` output line names an MSYS-family bash (Git Bash reports
 * `MINGW64_NT-…`/`MSYS_NT-…`, Cygwin `CYGWIN_NT-…`). The discriminator for
 * "the resolved executable is really Git Bash": WSL's bash.exe answers `Linux`,
 * so probing the uname prefix is what tells a Git Bash install from the WSL
 * launcher that bare-`bash` PATH resolution could otherwise return.
 * @param text - the captured stdout of `bash -c 'uname -s'`.
 * @returns whether the uname names an MSYS-family environment.
 */
export function isGitbashUname(text: string): boolean {
  return /^(MINGW|MSYS|CYGWIN)/.test(text.trim())
}

/**
 * Resolve the Git for Windows bash executable this executor spawns.
 * @param configured - an explicit `bashPath` config value, trusted as-is.
 * @param env - the environment to probe on Windows; defaults to the process environment.
 * @param platform - the platform to resolve for; defaults to the process platform.
 * @returns the first existing well-known location on Windows (machine-wide Git
 *   install, per-user install, a non-SystemRoot PATH entry), else `bash` for
 *   PATH resolution.
 */
export function resolveGitbashPath(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (configured !== undefined && configured.length > 0) return configured
  if (platform === 'win32') {
    for (const candidate of candidateGitbashPaths(env)) {
      if (candidateExists(candidate)) return candidate
    }
  }
  return 'bash'
}
