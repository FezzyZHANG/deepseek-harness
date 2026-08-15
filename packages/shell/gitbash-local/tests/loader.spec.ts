/**
 * REAL-composition tier (packages/AGENTS.md): boot the examples-owned
 * tool-gitbash Loader fixture as a subprocess through the same app/boot path a
 * deployment uses, execute real foreground and background bash commands
 * through the tool registry (the executor resolves and spawns Git for Windows
 * bash.exe), and assert the assembled model-visible surface: schema, prompt
 * section, and rendered results. Self-skips when no Git Bash resolves (the
 * probe runs the executor's own resolution and requires an MSYS-family
 * `uname -s`, so a WSL `bash.exe` does not qualify).
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import { isGitbashUname, resolveGitbashPath } from '@deepseek-ai/dsh-gitbash-local'

const gitbashProbe = spawnSync(resolveGitbashPath(), ['-c', 'uname -s'], { encoding: 'utf8' })
const hasGitbash = gitbashProbe.status === 0 && isGitbashUname(gitbashProbe.stdout)

const driver = fileURLToPath(new URL(
  '../../../../examples/acp-agent/tests/fixtures/shell/tool-gitbash/driver.ts',
  import.meta.url,
))
const configPath = fileURLToPath(new URL(
  '../../../../examples/acp-agent/tests/fixtures/shell/tool-gitbash/cordis.yml',
  import.meta.url,
))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

interface GitbashLoaderReport {
  schemaHasRunInBackground: boolean
  promptHasMarkerSection: boolean
  foregroundText: string
  backgroundText: string
}

describe.skipIf(!hasGitbash)('tool-gitbash through a real Loader composition', () => {
  it('registers the bash surface over the gitbash executor and renders real foreground and background results', async () => {
    let report: GitbashLoaderReport | undefined
    const { stderr } = await runLoaderSmoke({
      label: 'tool-gitbash loader smoke',
      tempDirPrefix: 'tool-gitbash-loader-',
      binScript: driver,
      libBinScript: driver,
      configPath,
      tsconfigPath: repoTsconfig,
      inspect: async (cwd) => {
        report = JSON.parse(await readFile(join(cwd, 'gitbash-loader-report.json'), 'utf8')) as GitbashLoaderReport
      },
    })
    expect(stderr).not.toContain('UNHANDLED')
    expect(report).toBeDefined()
    expect(report).toMatchObject({
      schemaHasRunInBackground: true,
      promptHasMarkerSection: true,
    })
    expect(report?.foregroundText).toBe('loader-ok\n')
    expect(report?.backgroundText).toContain('loader-bg-ok')
    expect(report?.backgroundText).toContain('[status: completed, exit code: 0]')
  }, LOADER_SMOKE_TEST_TIMEOUT_MS)
})
