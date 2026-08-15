# Agent Note: ACL runner 对 MSYS 共享内存的支持

Status: proposed

[English](2026-08-15-acl-runner-msys-shared-memory.md) | 中文

## 问题

Windows ACL 沙箱承载不了 MSYS 家族进程（Git Bash、Cygwin）。在 `dsh-sandbox-local` 的 Windows 档下，spawn 的 Git for Windows `bash.exe` 在运行任何命令之前即死：

```
bash (…) C:\Program Files\Git\bin\..\usr\bin\bash.exe:
*** fatal error - CreateFileMapping S-1-5-21-…-1000.1, Win32 error 5.
```

`WRITE_RESTRICTED` 令牌的第二遍检查只在 restricting-SID 交集允许处授予写权限，而 msys-2.0.dll 启动时的 `CreateFileMapping`（其共享堆/控制台区域，以用户 SID 命名）被拒绝。同一 spike 的两个加重事实：

- 该崩溃以普通子进程退出结算（观测到 exit 0），因此沙箱的拒绝签名与 runner 失败规则都抓不到它——隔离 shell 孪生会静默"成功"。
- 社区变通插件的解法是让 `ctx.sandbox.confine` 返回原始命令（fail-open 隔离），本仓标准拒绝该做法。

这阻塞了 `dsh-gitbash-sandbox`（[gitbash 执行器决策](../../implemented/feature/2026-08-15-gitbash-executor.md)）以及任何其他基于 MSYS 的受隔离 provider。

## 提案

给 windows-acl runner 增加一个显式选用、fail-closed 的 MSYS 模式：

- runner（自身不受限运行）**预创建 MSYS 需要的命名 section，其 DACL 授予本次调用的 restricting SID**（logon SID、Everyone 保活组、workspace/temp 写 SID）`FILE_MAP_WRITE`，然后照常在受限令牌下 spawn 子进程。子进程的 `OpenFileMapping`/`CreateFileMapping` 路径随后恰好在这些对象上通过第二遍检查。
- section 名称词汇表按 MSYS 运行时推导而非猜测：runner 从 MSYS 共享内存命名方案（`cyg.dll.*`/`msys-2.0.dll.*` 以用户 SID 派生的名字）枚举预期的 `\Sessions\…\BaseNamedObjects\` 名字，并把无法识别的布局当作失败，绝不当作放行。
- 该模式经显式 argv（`--allow-msys` 或从消费方线程化下来的沙箱 profile 标志）启用，经现有 `enforcement` 词汇报告为 `'partial'` 并在 wrap 事实中点名 MSYS 对象命名空间的豁免；它绝不把 wrap 升级为完全隔离。
- 失败语义保持 fail-closed：若预创建或 spawn 后的存活探测无法确认子进程已在令牌下启动，runner 像今天一样以 127 退出并携带 `windows-acl-run:` 签名——绝不无限制重试。

两端都有验收路径：在受限 runner 下 spawn 真实 Git Bash 的红测试（无 Git Bash 时自跳过，即 gitbash 探针）必须在改动前失败、改动后通过；断言该模式对非 MSYS argv 保持关闭的测试则钉住显式选用。

## 备选方案

### 为什么不放开整个对象命名空间的写限制？

restricting-SID 列表就是隔离机制；加入一个覆盖 `\BaseNamedObjects` 的笼统 SID 会重新授权所有携带它的对象的写入——这正是沙箱已在其 partial-enforcement 限制中记录的 Everyone 边界，而且被扩大到所有命名对象而非仅文件系统路径。按 section 的预授权把豁免限定在 MSYS 真正映射的对象上。

### 为什么不改为在 WSL 沙箱 provider 下运行 MSYS 进程？

通过把负载放进 WSL（bwrap/Landlock 在其中生效）来隔离的 `ctx.sandbox` 后端是一个自洽的替代方案，也可以独立落地，但它改变的是执行世界（文件系统映射、PATH、原生工具可达性）而非隔离宿主进程；它解决的是另一个消费方合同。它不能消除对 MSYS 进程宿主原生隔离的需求。

### 为什么不在 runner 里检测并拒绝 MSYS argv（什么都不做）？

那只是把静默的错误答案变成大声拒绝——无论如何都值得做——但会让 gitbash 家族在 Windows 上永久无隔离。本提案把拒绝保留为过渡行为，同时让真正的隔离变得可达。

## 开放问题

- 哪些 MSYS 版本的 section 布局可以被可靠枚举，以及该运行时是否容忍由其他进程创建的 section（cygheap 布局可能内嵌创建者假设）。
- 保活组是否需要扩大（例如某些对象类型需要 `ALL APPLICATION PACKAGES`），以及这会让已记录的 Everyone 边界付出什么代价。
- 会话内首次运行是否需要对象目录级别的配套授权（按会话的 `BaseNamedObjects` 目录创建）。

## 验收标准

- 在受限 runner 的 MSYS 模式下 spawn 真实 Git Bash 的套件（无 Git Bash 时自跳过，即 gitbash 探针）必须在改动前失败、改动后通过：命令运行、其文件效果停留在该模式的授权之内、外部写入以现有拒绝签名被拒。
- 断言未选用时该模式保持关闭的套件钉住 fail-closed 默认：未带选用的 argv 中的 MSYS 可执行文件被拒绝（runner 以 127 退出并携带 `windows-acl-run:` 签名）而非运行——无论受限与否。
- 断言预创建失败绝不放行的套件：无法识别的 section 布局在子进程 spawn 之前中止 wrap。
- wrap 事实报告 `enforcement: 'partial'` 并点名 MSYS 对象命名空间豁免，且该模式下没有任何 wrap 报告完全隔离。

## 风险

- MSYS section 词汇表由运行时推导；Git for Windows 更新可能悄然改变它，把"已隔离"变成"拒绝启动"（fail-closed 但用户可见）——枚举布局即拒绝是缓解手段，针对 runner 所在主机已装 Git Bash 的套件是预警信号。
- 以写授权预创建 section 会把这些对象在本次调用生命周期内的写表面扩大到同样运行在这些 restricting SID 下的一切；豁免范围受按调用的 SID 列表与 section 生命周期约束。
- 更深的耦合：本提案触及 MSYS 内部命名，而上游（Git for Windows/MSYS2）不对其做保证；上面的开放问题必须先经实验回答，本 note 才能转为 implemented。
