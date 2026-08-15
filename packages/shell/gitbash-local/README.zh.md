# @deepseek-ai/dsh-gitbash-local

[English](README.md) | 中文

`@deepseek-ai/dsh-shell` 执行器 seam 的本地 Service Provider，构建在 [`@deepseek-ai/dsh-subprocess`](../../subprocess/subprocess/README.md) 服务之上：`GitbashLocalExecutor` 每次调用都通过 `ctx.subprocess` 把 Git for Windows 的 `bash.exe -c <command>` 作为受管进程 spawn，并负责所有 Bash 层职责（命令默认值补全与上限、超时与取消分类、适合模型的终端环境，以及后台读取时面向模型的 stdout/stderr 合并）。输出界限、spill 文件、凭据清除、kill 升级和 dispose（资源释放）由 subprocess 服务负责。

执行器自行解析 `bash.exe`：依次探测机器级 Git 安装、用户级安装，然后是 PATH 条目——排除 `SystemRoot` 下的一切，因为 `%SystemRoot%\System32\bash.exe` 是 WSL 启动器，一个不同的 shell，它会以 Linux 语义响应 `bash -c`。显式 `bashPath` 配置按原样信任。非 Windows 主机上解析回落为裸 `bash`，此时本执行器退化为与 `dsh-bash-local` 完全一致的行为；本包面向想要 Bash 方言而非内置 pwsh 栈的 Windows 主机。

包根目录导出默认与具名的 `GitbashLocalExecutor` 插件及其 `Config`；`./src/resolve.ts` 导出零依赖的解析逻辑（`candidateGitbashPaths`、`resolveGitbashPath`、`isGitbashUname`），测试套件与覆盖率门禁探针共享它。

## 配置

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

## 把 Windows 主机翻转到 Bash 栈

内置组装在 Windows 上挂载 pwsh 栈（win32 上禁用 `bash-sandbox`/`tool-bash`，启用 `pwsh-sandbox`/`tool-pwsh`）。两个执行器家族注册同一个 `shell` 服务，因此不完整的 recipe 会在加载时大声失败——而且恰好只能挂载一个执行器。profile 或 home 的 `cordis.patch.yml` 可翻转整个栈：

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

`bash-sandbox` 保持内置的禁用状态：在 gitbash 行旁边重新启用它会双重注册 `shell` 服务，而且在 Windows 上它的隔离会把 MSYS 包进启动即杀死它的 ACL runner。翻转之后权限模式不再约束 shell 调用（见下）——仅在可接受该权衡时挂载。`dsh --profile web --dump-config` 展示补丁可寻址的行。

## 行为

- **每次调用都 spawn，不保留 shell 状态**：每次调用都启动新的非登录 `bash -c`，且不读取 rc 文件。
- **组装条目是一层，而不是最终值**：当组装中存在 settings 提供方时，本执行器以上面的条目为 base 注册该能力的 [`bash` 命名空间](../shell/README.md)，因此 `settings.yaml` 中的用户段会叠加其上，下一条命令即按新预算运行。schema 无法判定的值（正有限、`graceMs` 的定时器上界）会在写入时被拒绝，运行中的执行器保持它最后一份可用的段；没有提供方、或提供方脱离之后，运行的就是组装条目。
- **在受管进程之上应用配置预算**：`resolve()` 从配置补全 `workdir`／`timeoutMs`／`stdoutMaxBytes`，每次 spawn 都向服务传入显式的字节上限、spill 上限与 `graceMs`。该宽限期须为正有限值，且不得大于 [`MAX_TIMER_DELAY_MS`](../../util/timeout/README.md)。进程终止、退出后管道排空、尾部保留与有界 spill 文件是 [`dsh-subprocess-local`](../../subprocess/subprocess-local/README.md) 的机制。前台 `ShellExecRequest.stdoutMaxBytes` 可为某个受信任调用方提高单次 stdout 捕获预算；stderr 和后台运行仍使用 `maxOutputBytes`。
- **超时与取消分类**：`run()` 通过同一个 deadline 把经配置钳位的超时与调用方的信号融合；只有执行器自身的超时报告 `timedOut`，上游取消报告 `aborted`，自身因信号终止的命令两者皆不报告。
- **适合模型的终端环境**：`NO_COLOR=1 TERM=dumb PAGER=cat GIT_PAGER=cat`，与 `dsh-bash-local` 同一套；调用方的显式条目依旧优先。不注入 `MSYSTEM`：`bash.exe` 自行选择其 MSYS 环境（在清空该变量的环境下观测到 `MINGW64`）。
- **MSYS 方言事实**：命令字符串作为单个 argv 元素传给 `-c`（没有额外引号层）；`cwd` 以原生 Windows 形式传入，而 `pwd` 报告 `/c/...`；MSYS 参数路径转换在 shell 内生效，原生工具期望的前导 `/c` 参数会被改写为 `C:\`（`cmd /c` 必须写作 `cmd //c`）；从 bash 调用的原生 Windows 工具可能输出 CRLF 与 OEM 代码页字节，而 bash 自身输出是 UTF-8/LF。
- **后台进程**：`start()` 会立即返回活动的 `ShellProcess` 句柄且不应用超时；`readOutput()` 把基于偏移量的 stdout/stderr 读取合并为一条消费式增量，并在存在 stderr 时将其置于 `[stderr]` 标记下。运行中的进程属于 subprocess 服务，可在执行器重载后存活，并在服务 dispose 时被终止且等待退出。job id、所有权、轮询和通知属于通用 [`ctx.jobs` 运行时](../../jobs/jobs/README.md)，工具层会在其中注册该句柄。

## 模型体验

通过 `dsh-tool-bash` 间接影响；该工具会渲染此执行器有界的 stdout/stderr 尾部、后台进程增量、spill 文件路径与基础设施失败。

#### KV Cache 影响

不会直接导致 KV Cache 失效；请求前缀变更由具名消费方负责。

## 已知限制与暂缓事项

- **自身不提供隔离**：此执行器始终以 harness 进程的权限运行命令；需要隔离的部署可以组合沙箱执行器，每次调用的 allow/deny/ask 策略则属于 `tools/pre-execute`。
- **不存在隔离孪生：Windows ACL 沙箱承载不了 MSYS**：`dsh-sandbox-local` 的 Windows 档在 `WRITE_RESTRICTED` 令牌下 spawn 子进程，而 msys-2.0.dll 启动时的 `CreateFileMapping` 在该令牌下被拒绝（实测：任何命令运行之前即 `*** fatal error - CreateFileMapping S-1-5-21-…-1000.1, Win32 error 5`，并以普通子进程退出结算）。`dsh-gitbash-sandbox` 需要 ACL runner 上游支持 MSYS 共享内存；在此之前本执行器在 Windows 上不与任何沙箱后端搭配。
- **对 MSYS 后代的杀树覆盖是尽力而为**：subprocess 服务用 `taskkill /T /F` 终止 Windows 进程树；直接的 bash 子进程与普通前台链会随之死亡，但 MSYS fork 链（后台或子 shell 子进程）可能逃逸终止而成为孤儿。候选修复是在 `dsh-subprocess-local` 中引入基于 Job Object 的树杀。
- **没有持久 shell 或 PTY**：每次调用都启动新的非登录 `bash -c`；仅持久化 cwd 与交互式终端会话均继续暂缓。
- **面向 Windows，MSYS 专属**：其他平台上解析回落为裸 `bash`（此时与 `dsh-bash-local` 重复）；探针套件还要求 MSYS 家族的 `uname -s`，因此只有 WSL 的 `bash.exe` 永远不合格。
- **后台 spawn 失败提示只交付一次**：subprocess 服务不会为从未真正运行的进程缓冲任何输出，因此执行器把 `spawn failed: …` 注入恰好一个 `readOutput()` 增量；丢弃了该增量的读取方无法再恢复它。

凭据清除启发式规则与 spill 保留的注意事项随 [`dsh-subprocess-local`](../../subprocess/subprocess-local/README.md) 记录；这些机制归它所有。
