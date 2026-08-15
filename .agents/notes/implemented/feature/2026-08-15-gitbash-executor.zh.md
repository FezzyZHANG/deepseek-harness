# Agent Note: Git for Windows bash 执行器

Status: implemented

[English](2026-08-15-gitbash-executor.md) | 中文

## 问题

Windows 主机默认 pwsh 栈，而文档给想要 Bash 方言的主机留的逃生口——"用 WSL/Git-Bash 覆盖内置行"（[Windows pwsh 默认](2026-08-01-windows-pwsh-default.md)）——背后并没有真正的执行器。在 Windows 上重新启用 `bash-sandbox`/`tool-bash` 意味着用 `dsh-bash-local` 硬编码的 argv 去 spawn `bash`，而裸 `bash` 解析是一个陷阱：`%SystemRoot%\System32\bash.exe` 是 WSL 启动器，一个不同的 shell，它会以 Linux 语义和 Linux 文件系统视图静默应答 `bash -c`。社区的 Windows 痛点集中在 pwsh 方言上（命令无状态、Bash 语法翻译缺口），社区变通插件则在 seam 之外运行 Git Bash。

两项由 spike 发现并在此记录的事实，因为它们决定了设计：

- **Windows ACL 沙箱承载不了 MSYS 进程。** 在 `dsh-sandbox-local` 的 Windows 档下，msys-2.0.dll 在启动时即死：`*** fatal error - CreateFileMapping S-1-5-21-…-1000.1, Win32 error 5`——受限令牌在任何命令运行之前就拒绝了 MSYS 运行时的共享内存初始化，且该崩溃以普通子进程退出结算（观测到 exit 0），因此拒绝分类也抓不到它。隔离孪生因此需要 ACL runner 的上游改造（[提案](../../proposed/architecture/2026-08-15-acl-runner-msys-shared-memory.md)）。
- **`taskkill /T` 对 MSYS 后代的覆盖是尽力而为。** 直接的 bash 子进程与普通前台链会随树杀死亡，但 MSYS fork 链（后台或子 shell 子进程）可能逃逸并成为孤儿。

## 决策

在 `packages/shell/` 下新增一个包：

- **`@deepseek-ai/dsh-gitbash-local`**——构建在 `ctx.subprocess` 之上的 `ctx.shell` 执行器 seam 本地实现，逐调用镜像 `dsh-pwsh-local`（借用其发现/配置结构），同时保持 `dsh-bash-local` 的 argv 形状与环境集合：

  - **可执行文件解析**（`src/resolve.ts`，零依赖，使覆盖率门禁探针共享完全相同的定义）：显式 `bashPath` 按原样信任，然后在 win32 上依次探测机器级 Git 安装、用户级安装与 PATH 条目（去引号）——**排除 `SystemRoot` 下的一切条目**，因为 `System32\bash.exe` 是 WSL 启动器；否则回落为经 PATH 解析的裸 `bash`（非 Windows 主机上本执行器退化为与 `dsh-bash-local` 完全一致的行为）。套件的跳过探针还要求 MSYS 家族的 `uname -s`（`MINGW*|MSYS*|CYGWIN*`，即 `isGitbashUname` 判别器），因此只有 WSL 的 `bash.exe` 在任何地方都不会被当作 Git Bash。
  - **argv = `[bashPath, '-c', command]`**——与 `dsh-bash-local` 字节同形，因此 `dsh-tool-bash` 无改动地绑定：模型可见表面（schema、prompt 段、标记）就是现有的 Bash 方言，不交付任何工具包。
  - **`ENV_OVERRIDES` 与 `dsh-bash-local` 完全一致**（`NO_COLOR TERM=dumb PAGER=cat GIT_PAGER=cat`）；刻意不注入 `MSYSTEM`——bash.exe 自行选择其 MSYS 环境（在从环境中清空该变量的情况下观测到 `MINGW64`）。
  - **MSYS 方言事实记录在包 README 中**：`cwd` 以原生 Windows 形式传入而 `pwd` 报告 `/c/...`；MSYS 参数路径转换（前导 `/c` 参数会被改写为 `C:\`，因此 `cmd /c` 必须写作 `cmd //c`）；原生 Windows 工具可能输出 CRLF 与 OEM 代码页字节，而 bash 自身输出是 UTF-8/LF。
  - **保留 `runArgv`/`startArgv`/`onProcessDone` 子类钩子**，未来的隔离孪生可以再包装 argv 而无需改动本包。

接线交付但不切换任何默认（pwsh 先例）：一个 `tsconfig.host.json` 项目、`apps/cli` 与 `examples` 的 workspace 依赖（使 profile recipe 与 loader fixture 能解析裸包名）、一个恰好仅在套件跳过时激活的 vitest 覆盖率探针豁免（无 Git Bash 的主机；探针运行套件自己的解析加 uname 判别器），以及翻转 recipe——禁用 `pwsh-sandbox`/`tool-pwsh`、重新启用 `tool-bash`、插入 gitbash 行作为唯一的 `shell` 提供方（`bash-sandbox` 保持禁用：在 gitbash 行旁边它会双重注册该服务，且其在 Windows 上的隔离会把 MSYS 包进启动即杀死它的 ACL runner）——连同 `dsh --profile web --dump-config` 一起记录在包 README 中。

覆盖：纯解析/判别器/spawn 构造套件在所有平台运行；真进程套件（在真实 Git Bash 上的 run/start/生命周期归属）在没有 Git Bash 时自跳过，共享探针豁免在无 Git Bash 的主机上托起逐文件 100% 门禁。REAL-composition 层是一个 loader 冒烟：通过 app/boot 路径启动 `examples/acp-agent/tests/fixtures/shell/tool-gitbash/cordis.yml`，并经工具注册表执行真实的前台与后台 bash 调用。

## 备选方案

**给 `dsh-bash-local` 扩展 Windows 模式。** 与 pwsh 孪生被否决的理由相同：执行器的身份就是它 spawn 的 shell。Windows 模式会把可执行文件发现、WSL 启动器陷阱与 MSYS 方言事实焊在一个 README 合同写着"仅 POSIX"的包上。

**给 `dsh-tool-bash` 加方言参数。** 不需要：Git Bash 就是 Bash 方言，现有工具经组装无改动绑定——argv 形状对齐正是全部要点。

**现在就交付 `dsh-gitbash-sandbox` 孪生。** 否决：上面的 spike 表明 ACL 受限令牌 runner 在启动时杀死 msys-2.0.dll，且崩溃伪装成普通退出。靠禁用隔离来"工作"的孪生（社区插件的做法）不符合本仓的 fail-closed 标准；前置条件是 [ACL runner 提案](../../proposed/architecture/2026-08-15-acl-runner-msys-shared-memory.md)。

**把 gitbash 行接进内置 base bundle。** 否决：那是能力 PR 之上的 roster 决策，正如 pwsh 变更交付接线点而不切默认；在隔离孪生存在之前，翻转还会放弃 pwsh 沙箱的部分隔离，这属于用户的补丁而非内置默认。

## 后果

- Windows 主机可以用一条针对文档化行 id 的 profile 补丁翻转到 Bash 方言；两个家族注册同一个 `shell` 服务，不完整的 recipe 依然在加载时大声失败。
- 在隔离孪生存在之前，每个挂载 gitbash 的组装都未受限运行；README 在翻转 recipe 旁陈述该权衡。
- MSYS 后代可能逃逸 kill（`taskkill /T` 走 NT 父子关系；MSYS fork 链可能破坏它）。直接子进程与前台链有覆盖；`dsh-subprocess-local` 中基于 Job Object 的树杀是候选修复，已记录在 README 的限制中。
- vitest 的 Windows 排除清单未动：gitbash 套件不是 `windowsUnsupportedPackages` 意义上的"需要 bash"——它们自带探针，因此在装有 Git 的 Windows 主机上原生运行，在其他地方跳过。
- `apps/cli` 与 `examples` 各增加一个 workspace 依赖而不挂载插件；组装决策留给未来的 roster 变更。
