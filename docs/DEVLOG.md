# AxiomScript (AXS) 研发日志与跨会话接力档案

更新时间：2026-11-30（北京时间）；版本：DEVLOG-001。
代码仓库：https://github.com/aquaori/AxiomScript
开发分支：feat/verified-ir；PR #2：https://github.com/aquaori/AxiomScript/pull/2
最后确认全量 CI 通过的代码提交：bd855713bc4194309249924d94e98a99a8f144d4。
验收流水线：https://github.com/aquaori/AxiomScript/actions/runs/46326184172
截至撰写，后续 README、STATUS 的文档提交已推送，未合并 main；文档提交不改变代码验收基线。

## 0. 接力约定

本文件是累积研发日志，必须在每一轮涉及 AXS 的开发任务结束前增量更新、推送到开发分支，并向用户交付最新版文件。新会话先读本文件、docs/STATUS.md、原始研究 HTML 和实际源码，再查询 PR head、CI 及失败日志，不能直接相信上一次总结的完成度。保留历史记录；纠正错误时新增更正，不悄悄抹掉历史。区分已提交、已通过测试、模型定理、研究假设、未验证性能结论。

用户要求持续开发，尽量在同一轮完成有意义的完整研发与验收；不以阶段性跑通或特例作为全部交付。原任务是完成 P0、P1，推动基础架构、PRF、JRRS、PAC 等核心模块至少达到原成熟度估计的 60%，形式化证明、TS 覆盖、性能及工程生态达到 40%–50%。数字是主观工程估计，不能替代验收项。优先通用编译能力；禁止针对 Aevia 特判或专门硬编码来美化性能。没有用户授权不合并 main、不发正式 release。上下文实际剩余容量无法查询，日志是恢复依据。

## 1. 项目背景与目标演化

最初问题：能否让 JS/TS 静态编译为类似 C 的 EXE 或本地核心库，在汇编层明确内存操作，不携带 GC，并获得接近 C 的性能？用户提出 OwnerScript (OS)，最初考虑自动从 TS 推导 Rust 式所有权；开发者继续写 TS，OS 仅作为编译器内部语言。无法证明时给源码诊断或由 AI 提出可审核修改。后续为了避免 OS 与操作系统缩写冲突，命名为 AxiomScript (AXS)。目标包括原生 EXE/ELF、Node-API/Electron 高性能模块和 WASM；宿主 JS 引擎仍可有 GC。

用户提出借鉴 Deplens 的静态证据链、Agent 复核和 Harness，将 AI 变为编译候选生成器。研究随后不再要求固定所有权模型：TS 本就允许别名、共享可变对象和引用环，编译器可联合选择标量替换、栈、堆、区域、索引等内存表示，独立证明生命周期与访问安全。严格模式禁止追踪式 GC、运行时引用计数和静默 JS 回退；允许明确的分配、free、区域重置、边界检查。不能证明就拒绝，不得假设任何 AI 输出正确。TS 类型检查不是完整运行时语义证明。

用户希望达到论文级研究深度，允许重新设计方法。科研方向必须通过实际实现、反例、消融、形式化及相关工作比较验证，不能借外部 AI 数学突破的说法证明本项目正确或原创。论文级原创性目前尚未建立。

## 2. 原始理论研究

完整原始文件：docs/OwnerScript-Research-Prototype.html（保留原名，包含 SVG、理论、实验源码、结果和文献链接）。原始实验：research/ownerscript_frontier_experiment.py；原始 JSON 可从 HTML 导出。以下是接力必需的理论摘要。

### 2.1 PRF：Predicate-based Reclamation Frontier（谓词化回收前沿）

在程序点 p，将堆视为图 G=(V,E)，R 为全部活跃根（局部、全局、栈、闭包及宿主持有等）。L=Reach(G,R)；可释放集合 D 必须与 L 不相交，还须证明对象已分配、未释放、访问边界正确，并且不存在隐藏根或引用伪造、回收不可观察。安全性与资源进展分开：永远不释放虽然避免提前释放，却可能无界增长。

保守分析使用包含真实边与根的图；具体可达集合包含于抽象可达集合。若一个抽象分配点代表多个动态实例，还需证明实际释放单元及实例映射正确，不能仅凭抽象点不可达直接 free。

路径相关根谓词 rho(v)、边谓词 phi(u,v)，可达谓词 lambda(v) 是最小不动点：

    lambda(v) = rho(v) OR OR_(u,v in E) (lambda(u) AND phi(u,v))

固定任意合法谓词赋值，该方程退化为普通图可达性。条件互斥的根与边不能错误拼接。回收条件是已分配且未释放并且 NOT lambda(v)；仅当可安全重建条件时生成条件回收。可使用 bitmask、BDD、SMT 和抽象域控制爆炸。循环需要初始与归纳保持、退出与资源证明。

证书：保留集 S 包含 R，对所有现存边闭合，且 S 与 D 不相交。若存在从根到 D 的路径，必然穿过闭合边界，矛盾。验证器可只检查这些局部条件；若再用从根构造的见证证明 S 的每个节点可达，则可得精确性。图中不可达环可整体回收，无须引用计数。

最小成本证书：候选图加超级源和汇；已证不存在的根/对象边赋非负证明成本，真实或未知边及目标到汇的边赋无穷容量。最小 s-t 割给出固定可加成本模型的最低成本证书；共享引理、非加性成本和真实 SMT 时间仍需研究。

### 2.2 JRRS：联合回收与表示合成

联合选择区域映射 pi、事件调度 sigma、物理表示 tau 和证明 P，使目标 J 最小：

    J = alpha*T_exec + beta*M_peak + gamma*T_compile + eta*C_proof + zeta*C_modify

可采用归一化权重或 Pareto 前沿；安全、语义保持、无 GC/RC 和资源约束属于硬约束。候选包括栈、独立堆、区域、标量替换、AoS/SoA、稳定句柄、条件回收及存储复用。目标函数的代理指标不能当作实际运行时间。区域内可有共享及环，但退出时必须证明不存在逃逸引用，覆盖异常和宿主回调。

### 2.3 PAC：证明摊销编译

将昂贵证明搜索的成果转换成可独立重放的证书。缓存可验证的精确图可达见证；图修改后重放旧见证中仍成立的步骤，再传播补齐。进一步按函数/查询标识及源码、依赖、语义和版本建立增量关系；真正的全编译器查询缓存、规则归纳与摊销收益尚需证明和实测。命中缓存不等于可信。

### 2.4 AI Harness 与理论限制

Agent 可提出不变量、布局、回收计划、源码修改和优化候选；通过确定性验证器，失败反馈反例或诊断，超预算时退回静态候选或拒绝。源码改写成功编译不代表语义等价，必须人工审查或另有等价证明。未来考虑 CEGIS、SMT、可复用规则的验证及锁定重放。真实模型评估需要同预算静态/SMT/AI 对照。

任意程序未来使用精确判定与停机问题相关，不存在对任意 TS 程序总终止且精确的分析器。排除 eval、Proxy、动态原型、WeakRef/FinalizationRegistry 等未知或可观察回收行为；闭包、异常、async、并发、FFI 等需另建模型。浮点保留 JS number 双精度、NaN、负零；不得偷偷使用 fast-math 改语义。

相关工作：Tofte–Talpin 区域推导、Static Capabilities、Uniqueness Inference、Perceus、Access Graphs、Heap Space Separation Logic、Thresher、FastCheck、SAT Modulo Monotonic Theories、CFL-Reachability 最小割、Alive2、LLM-VeriOpt。PRF/JRRS/PAC 是项目研究命名，现有概念本身并非首创。原始 HTML 有完整链接。

## 3. 理论实验（原型阶段）

原始 Python 实验独立枚举简单路径作为 oracle，三对象六条非自环边，八种根集合。单世界 512 个图，双世界 262144 个有序组合，1572864 个世界–对象状态。精确不可达 393216；简单并集分析识别 54528，谓词分析识别全部 393216，错误释放 0；额外无条件释放机会 21888 个组合–对象槽位，涉及 18048 个组合；1152 项可达对象的非法释放主张对所有候选保留集都被拒绝。该数据仅支持有限图快照结论，不代表任意 TS 或运行时安全证明。

最小割实验 384 项任务，与独立穷举最低成本不符 0；完整不存在边事实 2232 项，最小割证书 1200 项，减少 1032 项（46.2%）。这是单位成本下证书事实数量的下降，非编译或运行加速。原型文档整理时复跑与 JSON 一致。

原始建议 P0–P6：形式语义、参考解释器、静态分析、证书与回收、JRRS、后端、AI 与评估。后续对话中的 P0/P1 是重新聚焦后的工程验收目标（动态引用/控制流/循环，通用数据结构/跨函数/模块/ABI），不能混淆为原始阶段已全部完成。

## 4. 实际编译器架构及文件地图

主链：TypeScript AST + checker (Node) -> HIR -> Rust lower -> CIR -> 独立 CIR replay + BDD allocation/release audit -> JRRS plan + 独立 layout replay -> LLVM IR -> Clang/LLD -> native、WASM、Node-API。PRF/PAC 在 lowering 生成和验证图回收证书。早期 bootstrap C bridge (src/cli.mjs) 仍可作为对照，不是主编译器；原生函数体直接生成 LLVM，C 只用于 native CLI 或 addon 包装。

- src/frontend.mjs：TS 受限语义提取、作用域及相对模块解析，HIR。
- crates/core/src/hir.rs、lower.rs、cir.rs：类型化 HIR、控制流和堆形状分析、CIR。
- crates/core/src/cir_verify.rs、symbolic.rs：独立类型/时间安全重放和 BDD 覆盖审计。
- crates/core/src/pac.rs：精确可达证明、缓存、增量修复、查询依赖索引。
- crates/core/src/memory.rs、schedule.rs：区域干涉、加权布局、联合回收调度及热点预算。
- crates/core/src/effects.rs、reuse.rs：传递性副作用和唯一记录身份擦除。
- crates/core/src/llvm.rs、batch.rs：直接 LLVM 降低、批处理 ABI。
- src/interpret.mjs：CIR 参考解释器，fuel 限制；与 JS/native/WASM 差分。
- src/axs.mjs、addon.mjs、metadata.mjs、wasm-host.mjs：CLI、原生扩展、类型声明、构建清单、安全 WASM 句柄。
- src/explore.mjs：候选布局的静态基线与可选 Agent 提议/反馈；模型无任意代码执行权限。
- formal/Frontier.lean：抽象图、堆、区域、循环、索引、保守图及标签定理；不是 Rust/LLVM 实现的 refinement proof。
- tests/：差分、伪造证书、ABI、语义负例及工具链回归。
- benchmarks/aevia/：固定上游文件及来源哈希、C/Rust 参考实现、实测脚本。
- docs/STATUS.md、AEVIA-BENCHMARK.md、PRF.md、JRRS.md、PAC.md、JRRS-JOINT.md、PAC-DELTA.md、FORMAL.md：状态、研究边界与技术细节。

建议运行：npm install --ignore-scripts；cargo build --release --bins；cargo test --release；npm test；npm run test:ir；按 .github/workflows/ci.yml 顺序运行所有专项测试。构建示例：node src/axs.mjs build examples/loops.ts --target wasm --out build/loops.wasm；目标 addon 输出 .node；native 指定 --entry。支持 check/hir/analyze/emit/verify/build/dev/explore/repair，--memory auto|scalar|stack|heap，--frame-budget，--cache，--plan，--batch on，--joint on，--opt 0..3。依赖 Node 20+、Rust stable、Clang 17+、LLD；Windows 需要 MSVC。模型默认不开启，显式授权后才配置 AXS_AGENT_ENDPOINT / AXS_AGENT_MODEL / AXS_AGENT_API_KEY。

## 5. 研发历史及已验收进展

### 5.1 前序开发（截至 7c32859）

初始 PR #1 已合并；PR #2 在 feat/verified-ir 持续研发。基础编译器实现原生及 WASM、直接 LLVM、显式对象分配和回收；有限世界/BDD、独立 CIR 验证、精确图证书及 PAC 缓存；固定对象拓扑、控制流共享续体、循环携带堆形状、引用身份合流。JRRS 加入存储消除、标量替换、区域复用、加权分配。后续支持固定数组、Float64Array 动态索引（读需显式 fallback）、Node-API 借用外部缓冲区、重叠视图、零拷贝写入、WASM 驻留数据；跨函数引用内联和模块导入，ABI 清单、声明、WASM 宿主句柄。

PAC 增量见证修复 1024 次图修改与独立求解一致。JRRS 联合搜索提前回收/拆分释放并重新分配区域；小型测试对象 frame 16→8 字节，存活对象指令步数 13→6，均为逻辑成本指标。Lean 已有图割、堆状态、区域、循环归纳和索引上界。前序基线 6bb91be：21 Rust 测试、151 native、599 WASM 与 599 CIR 基础/生成式差分、168 数组索引差分。7c32859（CI 46304085668）惰性条件表达式和副作用短路求值全绿。

### 5.2 本轮开发（2026-11-30，PR #2）

| 提交 | 能力和验收 |
|---|---|
| 381dcdc | 有限动态引用边：运行时标签记录身份，合成 may-edge 给回收检查器；36 差分通过 |
| 837120b / e30efa8 | 自有运行时长度 Float64Array；native malloc/free，WASM 有界栈；40 差分通过。首轮失败是空循环预言机 -0/+0，改用真实循环求值 |
| 490f9a2 / d899b05 | 传递性字段效果、带分支与循环的引用参数 helper；修复嵌套合流错误生成未变化别名的新标签；10 差分通过 |
| 6e59cce | 持久化 PAC 函数/查询序号到见证映射，验证旧缓存引用、修复相关图；暖缓存和标量编辑各 39 个 query hits |
| d600dc9 | JRRS 静态循环热点预算、最多 16 个组精确子集优化、规模更大密度启发式；Agent 验证错误反馈有限修复、拒绝重复/离线候选；测试通过 |
| 41547ea | null 有限域、null sentinel、局部 guard 收窄；10 差分通过 |
| 5173ea9 | 唯一标量记录身份擦除，循环内替换时同时求值所有新字段再写入同一记录；100 次循环只 1 次分配，6 差分及逃逸负例通过 |
| f7e2c7c | 嵌套 break/continue、for continue 执行 increment、生命周期边界验证；16 差分通过 |
| b9d398a | Lean reach_mono、may_edge_cut_sound、tag_dispatch_exact、nonnull_guard；检查通过 |
| bd85571 | 标量嵌套提前返回：将返回值和标志通过逐层循环退出传播；10 差分通过 |
| 4b9aead / ab8b9a6 | 更新 STATUS、README 的验证边界及支持语义；引入本文件链接 |

最终验收 CI 46326184172 的 Linux Native/WASM、Windows Native、Lean 三条链路全部成功；22 项 Rust 测试。上表新增能力已全部包含在这次 CI。专项测试包括固定引用 24 分支、8 差分；168 索引、36 动态边、40 自有数组、10 effects、10 nullable、6 reuse、16 break/continue、10 nested return。另有借用视图、模块、Joint、PAC、Agent 和伪造证书测试。不要将各套互有重叠的样本数随意相加为独立覆盖率。

## 6. Aevia 工程对照实测

来源：aquaori/aevia commit 8e2f00bab647c07805552da520f13e227a0a7707，apps/frontend/src/scene/eraseGeometry.ts，Git blob faf751d662f9fd5960c532b8137fcac31237552d；运行时校验原始 blob。自动把 distanceToSegmentSquared 的箭头函数改为声明并附返回类型，保持参数和主体。C/Rust 手写等价参考；同 Node-API 包装、O3、4 warmups、9 次轮转 wall-clock 样本。WASM copy 与 resident 分开。输入是合成数据，无浏览器渲染。

最新全绿 run 46326184172：AMD EPYC 7763 x64 Linux，Node v22.23.5、Clang 21.1.8、rustc 1.100.0。编译约 801 ms（报告口径），8 边界用例，全部批输出完全相等。中位耗时，ms：

| 条目数 | V8 | AXS Native | C | Rust | WASM resident | WASM copy |
|---:|---:|---:|---:|---:|---:|---:|
| 4096 | 0.03296 | 0.02238 | 0.01839 | 0.02051 | 0.02087 | 0.02659 |
| 65536 | 0.55263 | 0.35166 | 0.30755 | 0.34038 | 0.35648 | 0.51253 |
| 524288 | 4.63964 | 3.07317 | 2.96434 | 3.17020 | 3.11456 | 5.68940 |

同一轮完整几何 TS 模块运行、仅替换距离内核（并非完整模块原生编译）：240 atoms，322 intervals，全部区间相等；原始 V8 1.43912 ms，AXS Native scalar FFI 16.61624 ms，AXS WASM scalar FFI 1.87754 ms。说明细粒度 native 调用在此场景显著拖累性能，必须把完整计算模块一次编译或批处理。大输入 WASM copy 也慢于 V8。单个批内核性能接近 C/Rust，但不能推广到完整应用或声称 AXS 超越 C。不同 CI runner CPU 不同，禁止直接将两次绝对时间视为优化收益。没有足够 GC/RSS/p99/长期帧循环数据。

## 7. 可信边界与当前限制

有限别名域可包含 null；运行时标签记录真实身份，合成边是保守候选。当前实现未把全部根/边谓词关联精确嵌入 lowering，也未对标签范围/抽象映射做完整形式化。不能支持循环内任意增长堆或逃逸的新实例；identity erasure 只覆盖可证明不逃逸且固定字段标量记录。

自有数组长度截断后 0..4096（NaN=>0），负值等不合法长度和超上限 trap，不复现 JS RangeError，可导致 native 进程终止。WASM 预留每个 site 32768 字节逻辑数组空间；不包含全部栈开销。属于实验契约，不适合直接生产 addon。外部 buffer 原生调用需真实指针与长度，Node 包装验证类型、共享/脱离等；不能借用逃逸，raw WASM 导出不具备完整宿主保障。通用对象 ABI、例外、闭包、异步、原型、动态属性、并发仍未支持。

CIR 检查证明的是所表示路径的类型/时间/存储条件，不证明 JS 源程序与 CIR 等价。Rust 前端/降低、验证器、LLVM 代码生成、链接器、分配器及宿主 ABI 仍处于可信计算基。Lean 抽象定理不是对 Rust 源码的机械化实现证明。测试不等于一般正确性。Agent 反馈测试使用模拟 provider，真实模型对照、归纳规则和成本证据仍缺失。

## 8. 下一轮优先级及验收条件

1. P0：动态实例/分配点摘要与可执行释放单元；精确谓词根边相关性、循环不变量与 widening；保守退化且不错误接受。增加真实反例、随机图变更和控制流差分。将抽象标签及 null/身份复用连接到验证器。
2. P1：通用运行时集合、可返回/跨模块的对象 ABI、参数及别名敏感的函数摘要、常用 TS 语法和错误语义；禁止应用名/文件名特判。优先数组/向量容量策略、整数索引证明、动态记录、一般内部函数，完善资源限制及异常出口。
3. JRRS：可证安全的区域/动态存储复用、布局变换、循环内存和 SIMD 优化；实际硬件成本与确定性基线、不同内存模式消融。不将代理分数冒充速度。
4. PAC：真正依赖感知的函数级增量查询、版本锁定与缓存伪造负例；分别测冷编译、暖编译、微小编辑、结构编辑及证明搜索/验证成本。
5. Formal：定义可执行核心 TS 小步语义、可观察等价、CIR 内存事件及 verifier soundness；证明抽象模拟、回收和 lowering，并区分机械定理/测试；不使用 sorry 填充成果。
6. AI：确定性 solver 基线、结构化候选与反例反馈、真实 provider 对照（需授权）、验证接受率/成本/耗时，规则积累不假定必然收敛。
7. 工程：CI、Node/WASM ABI 声明、Windows addon、包发布和 Electron 集成，避免引入 GC/RC。真实 Aevia 完整模块优先，现有距离函数实验作为固定回归基线。对照 V8 预热与 cold、C/Rust、WASM resident/copy，包含分配密集负载、内存、跨 ABI、编译成本和源码改动量。
8. 维护本文件：每轮开始确认 branch head、最后全绿 run；新增实现、精确提交与测试、失败及修复、当前阻塞；每轮结束先落日志，再将最新版发送用户。不得宣称 P0/P1 已完成，直到通用验收逐项通过。

## 9. 当前里程碑判断

已从单文件、静态引用和少量数值核，推进到有界动态引用图、共享可变状态、跨函数效果、自有/借用缓冲区、多模块与常规循环控制流。基础架构与有限 PRF、JRRS、PAC 均有真实实现；不过 P0/P1 仍未全部完成，形式化/TS 语义/真实 AI 和完整 Aevia 编译仍有明显缺口。成熟度不是通过简单计数得到；上一轮百分比图只作为主观路线参照。后续优先实现验收缺口，不追求人为提高百分比。

## 10. DEVLOG-002：模块边界、失败传播、证明重放与真实遍历（2026-11-30）

### 10.1 任务与分支

本轮继续处理 P0/P1 的未达标项，以及细粒度 Native FFI 导致 Aevia 性能退化的问题。PR #2 在本轮开始后已由仓库侧合并；本轮继续使用 feat/verified-ir，新建草稿 PR #3：https://github.com/aquaori/AxiomScript/pull/3 。不由本轮代理合并 main 或发布 release。上一轮日志头部是历史验收信息，以本节最新检查点为准。

### 10.2 已通过验收的实现

- Harness/PAC：src/explore.mjs 和 src/axs.mjs 增加内容绑定的候选锁及离线重放，锁记录源码 HIR/CIR、编译器与 Harness 内容哈希、配置预算、候选及所选 LLVM 哈希。重放重新验证不可信候选，不请求模型；拒绝源码变化和篡改输出。共享不可变 HIR 快照，加入 joint 确定性基线。tests/explore.mjs 通过 loopback HTTP fixture、无效候选反馈后修复、断网重放和篡改拒绝。真实外部模型未运行，无真实模型接受率、成本或收益结论。
- Formal：formal/Frontier.lean 增加 ExecutableCut.all/check/checkWorlds 与 checked_sound/checked_world_sound，证明实际 Lean 布尔检查器接受时不可释放可达节点；每个有效世界必须被枚举。PackedRecord.element_bound/byte_bound 证明合法记录索引和字段偏移处于声明范围。Lean 全部通过。仍未证明 Rust verifier、TS lowering 和 LLVM 与 Lean 模型的端到端精化。
- 前端：模块级箭头函数、字面量常量（含负零）、标量返回类型推导；选定入口及静态可达调用图（--select），完整文件仍进行 TS 类型检查，非选定函数体不进入 AXS。type-only import 不引入运行时代码。通过 12 个箭头/常量差分断言。
- 参数敏感副作用：effects.rs 的参数索引/未知接收者域，流不敏感别名闭包、跨调用映射；lower.rs 按实际可能接收对象扩大边域，并包含循环条件副作用。未知嵌套字段和调用返回仍保守。tests/effects.mjs 验证一个而非两个接收者被扩大，4 个差分用例通过。
- 值记录 ABI：显式 @axsValue 或 --value-entries，必需数值/布尔字段展开为标量输入，Node facade（.node.mjs、.d.mts）使用自有数据属性描述符检查并复制。拒绝 Proxy、getter、缺字段、类型错误、可选字段、修改与身份比较；不是通用引用对象 ABI。首轮记录测试因 TS boolean union 表示失败，7eb31d9 修复，8 个 facade 差分通过。
- 原生失败传播：LLVM 生成 axs_checked_* 隐藏状态参数，跨 AXS 调用传播错误；每栈帧对实际活跃 heap/owned 分配点执行显式清理，正常释放清空指针槽，错误路径仅 free 仍活跃的指针。Node 非法长度 RangeError、分配失败 Error，CLI 返回退出码 3，batch 保留已产生的部分输出。测试 20 次重复失败后成功调用、嵌套清理、批量部分输出和 ASan/LSan。legacy axs_fn_* 与 WASM 仍 trap；不支持 TS try/catch/finally，不宣称完整异常语义。
- Packed numeric record array：显式值 ABI 下固定布局只读数值记录数组降为借用 Float64Array，const 元素视图捕获索引；HIR/CIR RecordLoad，独立 verifier 校验 stride 1..32、field < stride 和类型；LLVM/解释器执行合法形状、整数索引、边界检查；Node facade 拒绝稀疏数组、getter、Proxy。raw packed ABI 需遵守形状和生命周期。新 shared-buffer batch 支持每行数值参数、共享借用数组与 0/1 布尔结果，检查行输入/输出与共享缓冲区重叠，保留共享参数之间的合法别名和执行顺序。专项测试 Native/WASM、4 个布尔结果、边界/重叠/伪造 IR 拒绝均通过。尚不支持动态对象身份、引用字段或记录数组写入。

重要验收：7eb31d9 / run 46328571436（Harness、值记录、参数效果、Lean）；15ecc7a / run 46328928069（原生失败）；8c05576 / run 46329630470（记录数组及 shared batch）；71bf757805aad9c364aebb37e561c0c96657d667 / run 46329806261（完整 Native/WASM、Windows、Lean 和 Aevia 基准）。Rust 22 项单元测试通过，旧回归保留。仓库 README/STATUS 同步更新。

### 10.3 Aevia 实际源码编译与实测

基准 benchmarks/aevia/hit.mjs。上游 aquaori/aevia commit 8e2f00bab647c07805552da520f13e227a0a7707，apps/frontend/src/scene/eraseGeometry.ts，blob faf751d662f9fd5960c532b8137fcac31237552d。复制完整文件并核验 Git blob；使用最小纯类型 fixture，无可执行替换、无 Aevia 专用编译规则。选择 touchesEraser，自动编译其可达 distanceToSegmentSquared。原始函数体未改写。输入显式快照 ABI：x/y 数值字段、共享擦除路径。Native/WASM 与 V8 布尔结果完全相同；外层 cutIntervalsForStrokeAtom 仍由 V8 执行。

71bf757 的完整 CI，AMD EPYC 9V74，Node v22.23.5，O3，4 次预热，9 个轮转 wall-clock 样本取中位数（ms）。记录遍历编译 685.170 ms。

| 采样点 | V8 | AXS Native 单次批量 | Native 含打包 | WASM 驻留 | WASM 含复制 | 命中数 |
|---:|---:|---:|---:|---:|---:|---:|
| 4096 | 0.227448 | 0.434037 | 0.437691 | 0.458488 | 0.456664 | 615 |
| 65536 | 4.766212 | 7.085211 | 7.111294 | 8.081407 | 8.188386 | 9213 |
| 524288 | 36.919171 | 56.612138 | 56.564808 | 64.617808 | 66.078716 | 75027 |

65536 点 Native 逐次调用 15.039136 ms，单次批量 7.085211 ms，约 2.12 倍吞吐改善，但批量仍慢于 V8。524288 点 Native 批量耗时约为 V8 的 1.53 倍。旧距离内核同流水线 V8 3.522385 ms、AXS Native 2.160895 ms、C 2.172272 ms、Rust 2.580494 ms、WASM 驻留 2.404445 ms。不能以数值核性能推断真实遍历性能。

外层 240 atom、312 intervals：V8 1.200770 ms，替换整个 touchesEraser 为 native 3.631869 ms，约 3.02 倍耗时，所有区间一致；快照预打包，不计打包时间。旧逐距离 FFI 独立场景 240 atom、322 intervals：V8 1.150588 ms，Native 12.365520 ms（10.75 倍耗时），WASM 1.552816 ms。两个场景的随机数据不同，不可将绝对时间直接视为同输入改进。没有浏览器端、渲染、真实用户笔迹或 RSS 数据。

### 10.4 后续代码及待验收

412521e：LLVM 同一结构块内按不可变 SSA buffer/index/stride 复用支配性 RecordLoad 检查与基址；字段 load 仍执行。依据已验证 CIR 与物理计划对直接分配失败、记录访问失败和跨函数调用图取传递闭包，移除确定无 AXS 状态错误的 callee 后的状态读取/分支，不改变其可能不终止或其他宿主故障的语义。59267c5 新增检查数量、纯调用状态省略、合法输出与六种非法输入拒绝回归。990d7f6 在 hit 基准同一场景增加逐距离 Native FFI 对照，避免不同场景间比较。以 run 46330204830 为整组验收入口；完成前不得宣称这些优化已全绿或获得加速。

### 10.5 下一轮优先级与边界

P0/P1 未全部完成：动态实例增长和逃逸身份、精确路径谓词边/根关联、任意引用对象 ABI、嵌套字段敏感效果、动态对象集合、完整异常语义仍缺。形式化下一步将可执行 TS/CIR 语义和实际 Rust checker 对应，而非仅增加抽象定理。Harness 下一步真实 provider 需明确授权及凭据；对同预算确定性搜索比较候选接受率、成本、收益，扩展可验证的语义保持变换。性能优先通用循环归纳变量整数化、range/shape 证明与检查消除、内联、数据布局和闭包/动态输出集合，使完整几何模块进入同一编译单元。用户要求的成熟度目标是验收方向；不得把主观百分比当实测覆盖率。继续遵守 no GC/no RC、失败不静默回退、无应用特判和每轮追加日志。

### 10.6 补充验收（更新 10.4）

412521e8887358e232b739ed6a93fe874a16b093 的 CI 46330095743 已确认 Linux Native/WASM、Windows、Lean 全部通过。AMD EPYC 9V74、相同遍历输入及基准方法，4096/65536/524288 点的 V8 中位耗时分别为 0.228676/4.742001/37.077063 ms，AXS Native batch 为 0.373335/6.099587/48.776006 ms，含打包 0.380758/6.105701/48.809736 ms，WASM 驻留 0.409835/7.305776/58.382131 ms，含复制 0.406525/7.422471/60.074796 ms；结果全部精确一致。65536 点 Native scalar 为 13.974754 ms。批量相对逐次吞吐约 2.29 倍，相对 V8 耗时约 1.29 倍；524288 点约 1.32 倍。与 10.3 的同型号但不同 runner 对照，最大规模 Native 批量耗时降约 13.8%，仅为初步证据，不是受控同机 A/B。外层 240 atom、312 intervals 仍一致；V8 1.199280 ms，替换遍历的 Native 3.416247 ms。编译 696.998 ms。

附加回归 59267c5 的 LLVM 标签计数因正则过度转义失败（run 46330155302 / 46330204830），不是已验证 412521e 代码本身的失败；945edd7 修正正则。新对照基准和附加测试等待 run 46330461245 验收，不得以先前全绿运行替代该运行。以上最新已验证代码基线为 412521e。

### 10.7 本轮最终代码验收

945edd71816be2e45ab0655ab600c15d2a83376d / https://github.com/aquaori/AxiomScript/actions/runs/46330461245：Linux Native/WASM、Windows Native、Lean 全部成功。新增专项回归确认 1 次支配性记录检查、纯调用后零状态检查、6 类非法输入拒绝。该检查点取代 10.4/10.6 的待验收状态。此后仅文档提交。

最终基准 runner Intel Xeon Platinum 8573C，编译 796.502 ms。524288 点 V8 49.612418 ms，Native batch 51.648936 ms，Native 含打包 51.708169 ms，WASM 驻留 79.832771 ms、含复制 83.128675 ms，75027 命中，全部精确一致。65536 点 V8 6.339960 ms，Native batch 6.465499 ms，Native scalar 15.587484 ms。该 runner 上 Native batch 与 V8 接近（大规模耗时约 1.04 倍），不同 CPU 下不可将此结果推广为普遍持平。

同一场景的严格对照：240 atom、312 intervals，原版 V8 1.643624 ms；只替换距离函数（逐距离 Native FFI）15.290631 ms；替换整个遍历函数（Native traversal）4.124036 ms。三个版本逐区间完全一致。遍历替换相对逐距离调用约 3.71 倍吞吐改善、耗时降低约 73%；相对 V8 仍约 2.51 倍耗时。预打包在计时外，外层区间算法仍为 TS，不能称为完整模块原生化。无真实外部 LLM 评估，P0/P1 的任意动态堆及精确谓词关联等核心缺口仍存在，不能宣称已达到全部目标。

## 11. DEVLOG-003：性能可行性研究与架构重新评估（2026-11-30）

### 11.1 任务与检查点

用户要求暂停常规功能开发，优先验证最初目标：JS/TS 静态编译为不嵌入 JS 引擎、无追踪 GC/运行时 RC、接近 C/Rust 性能的独立原生程序；按科研方法推导新方案。继续使用 PR #3 / feat/verified-ir，未合并 main。生产编译器最后全绿代码基线仍为 945edd7（CI 46330461245）；本轮只增加独立研究脚本、CI 和文档，不提升 P0/P1 完成度或宣称新编译能力。

详细报告：[PERFORMANCE-FEASIBILITY-003.md](PERFORMANCE-FEASIBILITY-003.md)。本轮首次实验 commit 59595f5 / [run 46334035481](https://github.com/aquaori/AxiomScript/actions/runs/46334035481)，Intel Xeon Platinum 8370C；复验和消融 commit 6dee0c1 / [run 46334512236](https://github.com/aquaori/AxiomScript/actions/runs/46334512236)，AMD EPYC 9V74。两个实验 workflow 都成功；原始样本、二进制、LLVM 与计划见制品 axs-feasibility。源文件 benchmarks/feasibility/run.mjs、ablation.mjs 与 .github/workflows/feasibility.yml。12 种配置：V8/C/Rust、AXS auto/heap/stack/scalar/WASM、Bun JIT/EXE/AOT、AssemblyScript incremental GC，均运行成功；Bun AOT 为构建参数标签，未检查每个函数的机器码。版本 Node 22.23.5、Bun 1.4.5、Clang 21.1.8、Rust 1.100.0、AS 0.27.31。

### 11.2 独立原生数据

每配置 3 新进程，各 12 预热 + 40 计时，进程轮转；全部计时 checksum 和 JS 一致；AXS/C/Rust 独立 ELF 的 C 驱动只处理参数、计时、输出，不嵌入 JS 引擎；无 fast-math/FP contract。C/Rust 手工标量化记录与引用环，AS 采用等价类/数组，不能把差值全部归于 GC。中位数 ms（Intel / AMD）：

| 负载 | V8 | Bun AOT | AS GC | C | Rust | AXS auto |
|---|---:|---:|---:|---:|---:|---:|
| 数值 500000 | .781/.644 | 1.062/.660 | 1.020/.733 | .861/.615 | .700/.616 | .840/.615 |
| 局部引用环 500000 | 1.160/.824 | .684/.392 | 67.081/53.670 | 1.151/.818 | 1.151/.819 | 1.151/.818 |
| 唯一记录替换 500000 | 3.755/3.181 | 1.232/.943 | 25.954/20.879 | .710/.683 | .710/.683 | .710/.683 |
| 自有数组 12000 | 13.311/9.282 | 2.316/1.612 | 12.301/9.578 | 1.543/1.012 | 1.922/1.348 | 4.114/3.509 |

两台机器均支持记录替换优势（AXS 相对 V8 约 5.29/4.66 倍，相对 Bun 1.73/1.38 倍，接近 C/Rust），纯数值与 V8 接近，引用环显著输给 Bun，自有数组仍明显输给 C/Rust/Bun。V8 独立 GC trace 记录 1816 次 Scavenge、引用环 4、数组 115；不是计时运行。AMD 记录：AXS/V8/Bun AOT 启动（n=0 进程至退出，含父进程开销）3.140/35.303/8.888 ms；峰值 RSS 1716/55284/47436 KiB；样本 P99 .692/3.871/2.141 ms；AXS ELF 16240 字节（动态链接系统库），Node 124909296 字节（运行时），Bun EXE 109209776 字节；AS WASM 3414 字节不含 Node 宿主。120 样本经验 P99 非生产服务 SLO，未保证 JIT 达到全局最优。未测完整应用、长期服务、复杂动态对象图的实际 AXS 原生化。

### 11.3 反例与人工原型

AMD 同 runner 数组消融：AXS 原始 3.504940 ms，实验性移除 owned zero store volatile 3.657515，C heap calloc 1.010519，C 可复用栈 + memset .932344，C 全覆盖写入前不清零 .827444；九种边界输入及全部计时 checksum 一致。单独去 volatile 无收益；不能认为其他因素已独立测量。当前 native 自有数组不参与普通对象 stack/scalar 选择；索引使用 double 转换和逐次检查。LLVM 文本修改未进生产。后续需独立/交互消融：整数化、检查提升、分配复用、初始化覆盖、指令计数。

本地 AMD/Node22.16/Clang17 手工 C 与 JS 图表示实验（非 AXS）：相同伪随机引用图、262144 节点、8n 次访问、3 进程 × 12 样本，全部 checksum 一致。随机追踪总耗时 C heap pointer 20.501、region pointer 14.655、packed AoS 15.122、SoA 26.895；V8 对象 Array.from 32.207、加强 for 构造 22.503、TypedArray SoA 23.254 ms。顺序扫描分别 8.655、1.403、1.123、1.067、30.769、19.901、8.612 ms。区域化和布局选择有潜在价值，但 SoA 并不总优于指针/AoS；JS GC 未强制，C 包含明确释放，顺序扫描可合法消除未使用字段初始化。原始样本和复现代码附件 AxiomScript-Research-Experiments-003.zip；详见本轮报告。不能把手工原型结果当作 AXS 当前速度。

有限区域商图枚举：四节点、4096 图 × 16 根集合 × 15 非空目标区域，共 983040 状态。具体 oracle 可安全释放 94720，粗商图接受 82432，错误接受 0，保守拒绝 12288（约 13%）；强 confinement 30720 状态全部安全。证明：保守映射 q:V→Q 将具体可达路径映射为商图可达路径，故不可达资源组整体可释放。抽象引理和有限枚举不是完整编译器正确性证明。引用环不妨碍封闭 region 退出统一释放；容量及退出进展、异常、外部根和跨域边必须另证。

### 11.4 新研究方向及验收关卡

将 PRF/JRRS/PAC 推向证明驱动的资源组与联合表示特化：先证资源组生命周期、容量、身份/别名、效果、范围、初始化覆盖，再联合选择 scalar/stack/region、指针 AoS、索引 AoS/SoA、整数归纳变量、检查位置。输入 guard 可选择静态生成的合法原生版本，失败走同样无 GC 的保守版本或明确拒绝；画像不能替代证明，不引入运行时 tracing/RC/JS 回退。完整源语义到目标状态的模拟关系仍需建立；相关技术有区域推导、Perceus、LLVM SCEV/IRCE，不能声称学术原创性已确立。

后续优先 G1：通用自有数组整数化、范围检查提升、区域/栈复用和全写入证明，代表性数组负载在两台 runner 上达到同机 C 至少 80% 吞吐且不慢于 Bun AOT（AMD 当前 3.509 ms，C 1.012 ms 对应约 1.265 ms 目标）。G2：有限资源组内任意数量动态实例、容量和 nonescape 证明，直接编译通用 TS 图程序而非 C 替身。G3：基于访问分布选择布局，在 held-out 输入/不同 CPU 验证，保留反例。G4：完整独立实用 CPU 密集型应用，吞吐/RSS/尾延迟/启动/依赖/源码修改量/编译成本联合验收。全部是待实现、待证伪的研究关卡；不再以主观百分比或单个内核基准代替验收。若 G1/G2 失败，评估 TS→Rust/C++、显式所有权/区域约束等替代路线。

## 12. DEVLOG-004：scriptc 直接竞争对照（2026-11-30）

用户要求在独立原生性能研究中加入 Vercel Labs scriptc。生产编译器未修改，PR #3 未合并。实验提交 81cc8abd658c3568b5d6f7d52023f28f7270a077；[CI 46335350417](https://github.com/aquaori/AxiomScript/actions/runs/46335350417) 成功，制品 axs-feasibility 保存原始样本、二进制、IR、编译计划与数组消融。benchmarks/feasibility/run.mjs 增加 scriptc-native；安装使用 Node 24，计时的 V8 仍为 Node 22.23.5；scriptc 0.4.17，AMD EPYC 9V74，Clang 21.1.8，Rust 1.100.0，Bun 1.4.5，AS 0.27.31。scriptc build --optimization=speed，未启用动态回退；原四个 TS 内核逐字相同，仅外部计时/参数驱动不同。三进程各 12 预热 + 40 计时，所有 13 种配置均成功，无缺失，所有计时 checksum 与 JS 基准一致。

| 负载 | V8 | Bun AOT | AS GC | C | Rust | AXS auto | scriptc |
|---|---:|---:|---:|---:|---:|---:|---:|
| 数值 | .625237 | .659817 | .729600 | .616499 | .615532 | .615197 | .659176 |
| 局部引用环 | .825491 | .379394 | 54.486407 | .819102 | .818296 | .819358 | 14.522250 |
| 唯一记录替换 | 3.173466 | .937431 | 20.907516 | .682886 | .682911 | .682751 | .614386 |
| 自有数组 | 9.141669 | 1.610348 | 9.510188 | 1.013193 | 1.346439 | 3.517013 | 4.866220 |

单位 ms，均为同一轮中位数。AXS 相对 scriptc 吞吐分别约 1.07、17.72、0.90、1.38 倍。局部引用环中 AXS 接近手工标量化 C/Rust 与 V8，但 Bun 仍更快；该微基准不等价于一般动态堆，不证明全部差距来自 GC。记录替换 scriptc 反而快约 11.1%（吞吐），不能据无 GC 推导普遍性能优越。自有数组两者均输给 Bun/C/Rust。

| 负载 | AXS / scriptc 启动 ms | AXS / scriptc 峰值 RSS KiB | AXS / scriptc ELF bytes | AXS / scriptc P99 ms |
|---|---:|---:|---:|---:|
| 数值 | 2.964/4.668 | 1716/1684 | 16240/154784 | .653/.695 |
| 局部引用环 | 4.385/5.237 | 1716/2480 | 16232/158248 | 1.021/15.994 |
| 唯一记录替换 | 3.340/5.264 | 1716/1700 | 16240/154016 | .690/.704 |
| 自有数组 | 3.258/5.288 | 1716/2412 | 16376/213536 | 3.783/5.115 |

启动包含父进程 spawn 与进程退出，不是纯加载器时间；P99 仅 120 样本经验分位。ELF 包含不同程度的运行时与 I/O 封装，大小不能推广为全应用比值。构建耗时受缓存、顺序及 runner 干扰，不作结论。复现需固定 scriptc@0.4.17（本轮 npm 安装时解析到此版本）。scriptc speed 官方为 O2 加运行时/引用计数内联等优化，AXS/C O3；不是相同 LLVM 优化 pipeline 的受控消融。

同 runner 数组消融再次成功：AXS 原始 3.501762 ms，移除 volatile 3.688570，C heap 1.011316，C stack zero .932449，C stack overwrite .828431。单独移除 volatile 仍无收益。

相关工作修正：scriptc 官方 https://scriptc.dev/docs/how-it-works 明确描述运行时 RC + cycle collector，且可在编译器证明对象共同释放时执行 arena 分配。因此区域化本身不是 AXS 的独有贡献。https://scriptc.dev/docs/cli 描述 speed、PGO 和静态 tier 策略。后续 G1/G2 必须加入 scriptc 静态模式及其实际支持范围，在动态引用/跨区别名/共享根/循环对象图和真实应用下比较可证明的内存操作消除、运行时间、峰值 RSS、代码大小、编译时间与源码改动量。scriptc 数值、记录性能及更广语义/API 覆盖均是有力竞争证据；保留其胜出用例，禁止选择性报告。尚未检查 scriptc 机器码、引用计数事件或回收器执行轨迹，不将性能差距直接归因为 RC/GC。尚未验证长期服务、一般动态堆、端到端形式化及论文原创性。

## 13. DEVLOG-005：G1 证明驱动数组优化（2026-11-30）

### 13.1 任务与实际实现

用户要求继续性能优先研究。PR #3 / feat/verified-ir 保持未合并，不恢复常规 P0/P1 功能扩张。本轮将 G1 的三项假设进入真实生产编译链，而非手写 C 替身。

- ef0338e、a4afbf8、91615fa：memory.rs 对 verified CIR 中常量、Select、SlotLoad 及全槽位定义做保守容量推导，循环依赖、参数或未知值退回 4096 元素既有契约；Native auto/stack/scalar 在 frame budget 内使用逐站点复用空间，heap 或预算不足保留 malloc/free。WASM 仍保留每站点 4096 元素原有预算契约。FunctionPlan 增 owned_stack，验证时重算容量与 placement，包含混合堆/栈 accounting；错误清理不 free 栈，checked native 状态保留。103b018 测试 14 组差分、56 字节容量、伪造欠容量计划拒绝、heap/预算回退。[CI 46336206351](https://github.com/aquaori/AxiomScript/actions/runs/46336206351) 全绿。每函数逻辑预算非整个调用栈上界。
- 875ba35、fdf7c95：induction.rs 基于已验证 CIR 识别 canonical 正向 i=0;i<L;i++ 与反向 i=L-1;i>=0;i--；要求同一活跃 owned array、稳定长度、无目标释放/重分配、唯一槽位写入、精确单位步长、纯 header、无分支/嵌套循环/提前退出的候选 body。LLVM 使用 i32 槽、整数步进/比较；仅对匹配 object 和受 guard 支配的 header SSA index 消除检查，其他数值用途精确转回 double。未知、分数、偏移索引或不同步长保持检查。没有 fast-math 或 JIT。[CI 46336421747](https://github.com/aquaori/AxiomScript/actions/runs/46336421747) 全绿。
- e147728、7031521、ae579c0：induction 开关。fe34d46、eaf3078、5264ef9、cbc5cb0：独立 zero-elision 开关及 full overwrite 识别，要求同块分配与首次完整写循环之间无读、释放、调用或分支，填充循环无对目标读取且每次写入当前索引。逻辑长度为零时证明空真；错误退出不暴露私有数组。默认两项启用。CLI --induction on|off、--zero-elision on|off；JS API induction、zeroElision，--memory heap 用于关闭 native frame reuse。4000eb7 增 2x2x2 消融；43c3a0b 66 组 canonical/非 canonical 反例，完整 CI 46336807578 通过。c71a64c 增 JS 源语义 oracle、先读后写与重复分配别名反例，共预期 88 组；独立验收 CI 46337098244。
- 2d7e233：formal/Frontier.lean 增 forward/reverse integer invariants 与 full overwrite 后初始内容不可观察定理。[CI 46336928141](https://github.com/aquaori/AxiomScript/actions/runs/46336928141) 全绿。Lean 证明抽象整数和填充函数，尚未证明 IEEE-754/CIR recognizer/LLVM 的精化。识别器属于可信计算基。README/STATUS 已同步。

### 13.2 科学实验与证伪

同一代表性 TS 数组程序（12000 次创建长度 64/96 的 Float64Array，正向写满、反向累加），独立 ELF，严格 FP、3 进程 x 12 预热 + 40 样本，全部 checksum 对照 JS。benchmarks/feasibility/ablation.mjs 从原始 heap/no induction/no zero-elision 构建全部八种组合；验证生成 IR 的两处整数比较、零动态 load/store 检查、零初始化 store 与 768 字节容量，另有文本 nonvolatile 对照及手工 C heap/stack/overwrite。scriptc 固定 0.4.17。

前置验证：仅栈复用（CI 46336206323 AMD 9V74）auto 3.538509 vs heap 3.506315 ms，基本持平。整数化后（CI 46336421807 AMD 7763）AXS 1.239829、C 1.390245、Bun AOT 1.8823485、scriptc 6.403421、V8 10.747737 ms。2x2 同机实验 [46336590004](https://github.com/aquaori/AxiomScript/actions/runs/46336590004) AMD 9V45：原始 2.969465、stack 2.851556、integer 0.6796615、combined 0.595719、C heap 0.598723、C stack overwrite 0.498897 ms；组合约 4.98x，主要收益来自整数化与检查消除。

最终三因素消融中位数 ms：

| AXS 配置 | Intel Xeon 6975P-C | AMD EPYC 9V74 |
|---|---:|---:|
| 原始 heap | 2.7125225 | 3.5057595 |
| 仅 stack | 2.626196 | 3.5406415 |
| 仅 integer | .7160965 | 1.124355 |
| stack + integer | .6734035 | 1.0813905 |
| 仅 zero elision | 2.596288 | 3.376209 |
| stack + zero | 2.5385115 | 3.4777275 |
| integer + zero | .546842 | .8583395 |
| 全部 | .5236795 | .8287105 |
| C heap calloc | .9097505 | 1.0149455 |
| C stack zero | .8088985 | .933403 |
| C stack overwrite | .5316045 | .831239 |

[46336807588](https://github.com/aquaori/AxiomScript/actions/runs/46336807588) Intel 与 [46336928038](https://github.com/aquaori/AxiomScript/actions/runs/46336928038) AMD 两个 workflow 均成功；完整 AXS 相对原始约 5.18x/4.23x。独立 13 配置 suite 数组中位 ms：Intel V8 8.0238495 / Bun AOT 1.270999 / scriptc 5.0279945 / C .910156 / Rust 1.07482 / AXS .5277095；AMD 9V74 V8 9.433905 / Bun AOT 1.6073915 / scriptc 4.854672 / C 1.008061 / Rust 1.354881 / AXS .830633。所有计时结果一致；原始样本、IR、计划、二进制由 axs-feasibility 制品保存。AXS 最终两台均达到 G1 代表性负载 C >=80% 吞吐、快于 Bun AOT；与手写 C stack overwrite 接近。不能据此声称普遍快于 C、scriptc 或 V8，且 C/Rust 是人工等价实现，非完全同 pipeline。只改 volatile 的实验仍不稳定，不能把性能差异拆成独立可加成本。

### 13.3 研究推导和后续

将此前资源组研究具体化为证据联合优化：生命周期证据决定物理分配，整数范围证据决定数值表示与访存检查，首次写覆盖证据决定初始化需求。对于 length L∈[0,4096]，正向头部 i∈[0,L]，进入体时 i∈[0,L)，下一头部 i+1≤L；反向初值 L−1，头部 i∈[-1,L−1]，进入体时 0≤i<L，下一头部 i−1≥−1。所有此范围整数可精确表示于 double/i32，且 8i+8≤8L≤32768。全覆盖填充在无先行读取条件下使每个合法元素只依赖写入序列，与初始存储内容无关。证明要求同一分配实例、无未知副作用破坏长度/身份、不逃逸和失败清理；本轮 recognizer 保守匹配 verified CIR，不接受用户/模型声称的范围。

当前 G1 代表性性能关卡已通过，通用性仍受 canonical owned array 限制；非标准循环、任意索引、借用/packed record 及 Aevia 全路径未享受全部新优化。未完成一般 dynamic heap instances、区域跨对象身份、真实服务、完整 TS 语义与精化证明；不提高虚构成熟度百分比。下一轮按 G2 推进有限资源组的动态实例和容量/逃逸证明，保留 scriptc 与最强 C/JS 对照；扩展 held-out 数组、借用/packed record 索引证明，谨慎处理 shape/cap guards；固定原始四个负载和反例，不能为了通过 benchmark 更改语义。仍无 GC/RC，不使用应用特判。维护增量日志并保留历史。

### 13.4 最终验收

c71a64cab2e0ce3adff872836ab13f8f9b4ceeee 的 [CI 46337098244](https://github.com/aquaori/AxiomScript/actions/runs/46337098244) 已全部成功（Linux Native/WASM、Windows Native、Lean），日志确认 88 组 JS/优化 Native/基线 Native/WASM/CIR 精确差分，包括先读后写、重复分配别名及保守回退反例。[独立性能复验 46337098241](https://github.com/aquaori/AxiomScript/actions/runs/46337098241) 同样成功。该提交取代此前待验收状态，是本轮最新确认的代码/测试基线；随后 README、STATUS、DEVLOG 为文档提交，PR #3 不合并。

## 14. DEVLOG-006：G2 跨分配点的资源组复用（2026-11-30）

### 14.1 实现

G2 的第一个子目标是跨分配点复用运行时长度的自有数组，不直接扩张语言特性。原本每个 owned site 各有栈后备；本轮按已验证 CIR 的 Alloc/OwnedAlloc/Release 建立干涉图，同一时刻可能存活的对象不能共享后备空间。容量取组内各 site 的上界最大值。14 个以内的站点使用既有精确分组算法，更多使用贪心；按热度代理分配有限栈预算。Native 未入选的站点继续显式分配及释放；WASM 保留每个站点最大 4096 元素的既有容量契约，但非干涉站点可共享后备。
- 3de9f0f、ce2306f：memory.rs 与 llvm.rs 接入 owned_regions。独立占用重放检查分配、释放、分支合流、循环入口/出口、返回及容量、预算、成员唯一性；不依赖规划器的分组结论。LLVM 每组只生成一个物理 alloca，逻辑数组长度和身份仍单独维护，重新分配仍须遵循 G1 初始化规则。
- 8df286e、ae7f6cd：Rust 规划器测试、Native/heap/WASM 差分、重叠证书拒绝与重用后零初始化测试。
- 31da9f0：独立性能套件增加 regions 负载（两个顺序生命周期的数组），保留原四个负载和 scriptc。相同 2048 字节预算下，比较自动共享组与人工指定经验证的不共享计划，后者一个站点回退堆分配；保留相同的 induction/zeroElision 设置，C/Rust 使用手工共享栈数组作为强对照。
- 首轮 CI 46338138499 的 Linux 测试在新断言失败：字面量长度实际走固定数组路径，而非 OwnedAlloc；G1 88 组差分和已有 owned 测试通过。Windows 和 Lean 通过。ed9da0a、9bc6280 将新增测试及基准改为可推导容量的局部变量，保持算法及数组长度不变。

### 14.2 证明边界与验收

对每个区域 r，任意可达程序点的活跃成员数至多为 1，且其容量不超过区域容量。分支和循环的占用状态由验证器独立重放，不是依赖训练输入的猜测。这只是有限分配点的区域复用，尚未实现同一站点任意多个同时存活动态实例、跨区域一般对象引用、身份比较或动态对象图整体编译。Lean 既有证明不构成新增 Rust 实现的精化证明。

最终待验收代码及基准提交 9bc6280，常规 CI [46338467316](https://github.com/aquaori/AxiomScript/actions/runs/46338467316)，独立性能 [46338467285](https://github.com/aquaori/AxiomScript/actions/runs/46338467285)。截至本记录时 Lean 已通过，其余仍运行，尚不能宣称最终回归全绿或报告实际性能增益。理论容量：128 与 256 个 f64 的非重叠站点独立需 3072 字节，共享需 2048 字节（减少 1/3），在 2048 字节预算下可避免一个站点堆回退；实测须由最终报告确认。PR #3 不合并。

## 15. DEVLOG-007：G2 动态对象图与联合表示（2026-11-30）

### 15.1 G2.1 最终验收

9bc6280 的常规 CI 46338467316 和独立性能 46338467285 均全绿。Intel Xeon 6975P-C，regions 负载中位 ms：V8 22.454、Bun AOT 6.414、scriptc 22.555、Rust 4.080、C 2.968、AXS 2.964。固定预算 2048 B 的无共享与共享分别为 3.045、3.009 ms，收益约 1.2%；主要贡献是节约后备空间并消除一个堆回退。

### 15.2 G2.2 动态区域图

新增 src/region-graph.mjs、axs graph 命令和 tests/region-graph.mjs。复用已有 TS frontend/HIR，但本阶段使用独立实验性 JS 约束推导和 C 降低，不冒充已并入 Rust CIR。形状由固定字段集合推导，引用为类型化的 (shape, one-based row) 句柄，0 为 null，区域扩容时索引稳定。多个形状允许相互引用，单个分配点可产生大量同时存活实例，身份比较、字段变更和环不需 RC/GC。每形状一个动态区域，几何扩容；不暴露物理指针。函数退出/错误统一释放，循环在无外部引用参与的保守条件下插入 mark/reset；可能逃逸到外层的实例保留至函数退出。独立类型重放、布局证书检查和词法 mark 重放均已实现。区域峰值指已保留的行与后备字节，非进程 RSS 或精确可达对象数量。

d67a871 增 Lean 动态句柄边界、旧区域前缀对根闭合时回滚安全、布局观测等价抽象定理，46340174843 验证通过；不构成 JS/C 精化证明。f3dac91 区域统计通过：1000 轮累计 50000 个对象，1000 次回滚，峰值仅 50 行、1024 B；逃逸链表 1000 行/16384 B；跨形状图 2000 行/32768 B。AoS/SoA 一致。

### 15.3 首轮失败与联合布局修正

46339849322（AMD EPYC 9V45）首次图基准中位 ms：
| 负载 | V8 | Bun AOT | scriptc | C | AXS auto | AXS AoS | AXS SoA |
|---|---:|---:|---:|---:|---:|---:|---:|
| cycle | 1.080 | .362 | .722 | .207 | .304 | .304 | .658 |
| wide | .600 | .832 | .520 | .310 | 1.214 | .450 | 1.213 |
| dirty | .597 | .516 | 1.707 | .390 | .474 | .470 | .481 |

wide 反例表明仅字段读取频率不足以选择 SoA，链式引用访问存在依赖。8f8082b 引入字段可观察性分析和引用敏感布局选择；未被读取的字段允许去掉物理存储，但初始值和写入右值仍求值，保留句柄、边界及异常行为。证书不能抹除可观察字段。宽对象六字段中仅 next/x 保留；自动选择 AoS。静态启发式非全局最优，强制 AoS/SoA 与 prune 选项用于消融。

### 15.4 最终双机验证

ec66092 的 46340400940（Intel Xeon Platinum 8573C），ef67c44 的 46340548250（AMD EPYC 7763），全部执行组成功，无缺失。Node 22.23.5、Bun 1.4.5、scriptc 0.4.17、Clang 21.1.8，独立三进程，每进程预热 8 次、测量 20 次，所有样本输出逐一校验 JS。中位 ms：

| CPU/负载 | V8 | Bun AOT | scriptc | C | AXS auto |
|---|---:|---:|---:|---:|---:|
| Intel cycle | 1.6630905 | .8534725 | 1.2602855 | .390122 | .4817675 |
| Intel wide | 1.53925 | 1.897229 | 1.059851 | .6298905 | .540745 |
| Intel dirty | 1.1363705 | 1.2341815 | 3.1699665 | .556206 | .695983 |
| AMD cycle | 1.7077765 | .739536 | 1.1473305 | .355852 | .592881 |
| AMD wide | 1.081838 | 1.1288865 | .782727 | .4482655 | .5309 |
| AMD dirty | 1.2665445 | 1.003421 | 3.5395405 | .537973 | .685946 |

wide 完整 SoA / 完整 AoS / 裁剪 SoA / 裁剪 AoS（ms）：Intel 1.5082005/.946275/.8533715/.540788；AMD 1.7414695/.6478545/1.037019/.530514。自动方案比完整 SoA 快 2.79x/3.28x。相对 C 的吞吐在全部六组约为 60% 至 116%，不能普遍声称 C 级；C 对照保留完整宽对象字段。AMD cycle 的 AXS p99 为 3.369 ms，高于 V8 的 3.071 ms，故无全面尾延迟优势结论。

dirty 使用 Aevia 原始脏矩形队列合并语义的链式适配，并以固定提交 8e2f00bab647c07805552da520f13e227a0a7707 的原始队列作独立 oracle，替换调度/渲染为 mock；2000 帧中全量重绘与批量各 1000 帧，校验和 1000094000。不是直接编译原模块、真实 Electron/浏览器 UI 或整应用 benchmark。原四组、regions、G1 消融继续保留。

ef67c44 的常规 CI 46340548234 三作业均成功；129 组 JS/图原生差分（Linux），空引用别名检查、篡改布局拒绝、ASan/UBSan/LSan 路径与 24 次分配失败注入（AoS 8、SoA 16）通过。Windows 作业通过原有原生回归，不等于新图后端 Windows 验收；Lean 通过抽象定理。所有性能与完整测试链接见 https://github.com/aquaori/AxiomScript/pull/3 。

### 15.5 阶段结论及边界

G2 有界研究目标已落地并复验：多实例、跨形状引用和循环图、区域生命周期、AoS/SoA 及字段存储消除，代表性图负载同机对照；未完成通用生产级 G2：独立图后端还未并入 Rust CIR，未支持跨函数引用 ABI、外部逃逸、动态数组/属性、JS 互操作、WASM/Node-API 图后端、普遍区域精确回收、完整 Aevia 直接编译、端到端精化证明。未合并 PR #3，不能用假定完成度或单一 benchmark 掩盖限制。下一步需优先将图语义与区域证明移入共享 IR/验证层，并扩展真实调用图和不改写源模块的验收。

## 16. DEVLOG-008：G3 泛化研究与跨迭代生命周期优化（2026-11-30）

### 16.1 固定语料与基线

以 baffa820（baffa820e7e30bfa118b4e44d4cfdb2948373e87）为改动前基线。b89c1a81 固定 benchmarks/generalization/manifest.json；21 个外部文件（14 TS、3 JS、4 SunSpider JS）、48 个确定种子生成程序（1096307507）、12 个针对性反例，总计 81。外部源码逐个核验 Git blob 哈希，不改写源码；模块接受与入口执行分别计数。35d1572/6201b44 增加运行器和 CI，75dd4af 区分生成器类型错误，edbb30c 补齐固定版本 Turf 类型依赖。

基线 CI 46342978124：外部 TS 24 次模块/入口尝试全部拒绝，外部 JS 0/3，SunSpider 0/4，反例 7/12 差分通过，生成程序 36/48。后验发现其余 12 个生成程序本身有 TS 可空引用诊断，故 36/36 类型有效生成程序通过，不能说随机合法 TS 的覆盖率为 75%。

改进后 CI 46343710903：外部 TS 接受 6/24（2 次整模块仅编译、4 个入口实际执行通过），其他 18 次拒绝；其中仍有 4 个外部 TS 文件存在依赖或类型诊断。外部 JS 及 SunSpider 仍为零，反例与生成程序集保持基线结果。全部接受来自实验图后端，主 Rust CIR 的外部源码接受数仍为零。PixiJS 原始 pow2.ts 的 nextPow2/isPow2/log2 以及 squaredDistanceToLineSegment 共 35 组入口差分通过。公开开发集不是盲测集，JS 兼容性检查不是官方 SunSpider 分数，也不能据此估计全生态覆盖率。

### 16.2 已验收优化

- fde8b5f：有界对象年龄分析。仅对单一循环、单一分配点、无引用字段的平坦记录、可证明跨迭代根年龄上界的程序使用固定环形槽位（容量最多 64）；抽象不动点与容量重放，拒绝不确定控制流。证明成立时可消除区域 extent 检查，仍保留空引用检查；可关闭环复用及检查消除做消融。
- 577755c：无环标量调用图及错误传播；aeaffba/794b3d6：图后端精确 JS 位运算、余数、数值 truthiness、参数赋值；保留 NaN/负零语义，未启用 fast-math。2d9a9c8/99027eb：未初始化局部变量的确定赋值检查；450f74d：裁剪字段后基于加权热度选择 AoS/SoA。
- 8e02dad：Lean 抽象环槽位注入性、存活年龄保持及覆盖排除定理。CI 46343604201 全部作业通过，G3_TEST 347 组；100000 次对象分配下，保留最近两个/三个对象的区域容量由 1048576 B 降至 16/24 B，始终保留早期根的反例仍为 1048576 B。ASan/UBSan/泄漏检查通过。容量为区域存储，不是整个进程 RSS。
- ee7ab6d/21776aa/f522f45：图后端内部引用辅助函数内联，参数只求值一次，局部标识符新鲜化，保持调用者区域内对象身份及修改，拒绝直接伪造内部 inline 操作；ToUint32 常见范围使用安全 int64 转换。仅支持受限单终结返回、无循环辅助函数，不是跨模块通用引用 ABI。CI 46344124007 Linux Native/WASM、Windows、Lean 全部通过，G3_TEST 383 组；图后端本身仍为实验性 Linux 原生路径。

### 16.3 独立性能结果

c0862ca/a0c991f 增 benchmarks/generalization/perf.mjs 及 CI。每个负载 200000 次循环或重复调用，3 个新进程，每进程 8 次预热与 12 次计时，轮换顺序、逐样本校验，RSS 独立测量。PixiJS 原函数未修改，仅追加重复调用驱动。Node 22.23.5、Bun 1.4.5 AOT、scriptc 0.4.17、Clang 21.1.8。

AMD EPYC 9V45，CI 46343841662，中位数 ms：

| 负载 | V8 | Bun AOT | scriptc | AXS 原区域 | AXS 环+检查 | AXS auto |
|---|---:|---:|---:|---:|---:|---:|
| rolling-two | .535193 | .202532 | .751630 | .194034 | .186222 | .189302 |
| rolling-three | .657965 | .742917 | 1.002543 | .290208 | .284384 | .289131 |
| retained-root | .535895 | .607816 | .860335 | .199025 | .189597 | .191213 |
| pixi-pow2 | .485463 | .835904 | .679817 | 13.981715 | 14.868505 | 14.039601 |
| pixi-distance | .463010 | .777793 | .821298 | 1.925347 | 1.912918 | 1.941601 |

rolling-two RSS KiB：V8 55304，Bun 47812，scriptc 1604，AXS 原区域 3548，AXS auto 1868。区域复用的主要收益是空间复杂度，耗时改善较小；不能断言 RSS 优于 scriptc。PixiJS 两个负载是明确性能反例。

AMD EPYC 7763，CI 46344123979（f522f45），中位数 ms：

| 负载 | V8 | Bun AOT | scriptc | AXS auto |
|---|---:|---:|---:|---:|
| rolling-two | .941197 | .372268 | 1.617972 | .372829 |
| rolling-three | 1.074578 | 1.360855 | 1.930203 | .563368 |
| retained-root | .947376 | 1.110991 | 1.754526 | .371566 |
| pixi-pow2 | .934224 | 1.845528 | 1.306248 | 8.922817 |
| pixi-distance | .925726 | 1.568152 | 1.578652 | 3.399979 |

全部组完成且校验一致。第二台 CPU 上 AXS 在 rolling-two 与 Bun 基本持平，两个 PixiJS 负载仍慢于全部对照。跨 CPU 的绝对耗时不可直接比较。尚无同机证据证明 ToUint32 改动的独立收益。

### 16.4 已提交但待验收

18d0d9d/96bcdf5：整数范围证书、0/+1 归纳变量、位运算转换和非负整数余数特化，小型无分配无循环标量函数调用点特化；外部参数初始值始终视为未知。d09dc84/59d8958 新增反例与独立计算消融（compute-base、range-only、inline-only）。f8680f2/191b416/e951f12：固定根前缀与瞬态环组合，针对紧随分配的唯一一次 null 捕获保留独立槽位，延迟捕获仍拒绝；新增测试和 Lean 抽象前缀不相交定理。以上未获得完整测试结果，不计入已验收能力。

GitHub Actions 46344486920/46344486903 及 46344695591/46344695696/46344695592 在开始阶段失败，未提供步骤记录，日志接口返回 BlobNotFound；重跑 46344695696 仍失败。无法确认具体原因。云端本地 shell 无法获取该私有仓库的完整源码，未伪造本地执行结果。最后确认完整通过的代码提交为 f522f45，待验收代码检查点 e951f12。

### 16.5 结论与后续

G3 已建立可复现的公开开发语料和失败分母，并揭示真实源码覆盖不足及数值路径性能反例。环形复用证明一个窄类跨迭代程序可以达到 O(1) 区域容量，但任意逃逸根和一般动态引用图仍未解决。先恢复 CI，验证新整数/内联/固定根策略及同机消融，再扩大真正独立的冻结盲测集、长期混合负载、标准套件和依赖完整的原始项目。图语义并入 Rust CIR、通用跨函数引用 ABI、外部逃逸、动态集合、WASM/Node-API 图后端、完整 Aevia 直接编译和端到端精化证明均未完成。PR #3 未合并 main。

## 17. DEVLOG-009：G3 前瞻性语料、位级数值转换与栈环区域（2026-11-30）

### 17.1 接力与验收基线

上传的 DEVLOG-007 落后于仓库；本轮开始 PR #3 head 为 4d7ccc6，已有 DEVLOG-008。本轮查询 CI 46344124007 的 Linux Native/WASM、Windows Native、Lean 三条作业均成功；e951f12 后续待验收整数/内联/固定根方案的 CI 46344695696 三作业均 failure 且无步骤记录。保留 f522f45 为最后确认完整通过的代码检查点。未合并 main，未发 release。

### 17.2 新编译器实现与独立实验

- 8ea9049（94f9e55 修正生成 C 的换行转义）：实验 graph backend 的 ToUint32 保留原常见范围快速路径，其他输入从 IEEE-754 binary64 符号、指数、有效数提取截断后低 32 位，替换 fmod/trunc 慢路径。bitwiseBits:false 保留原转换实现，未改变 JS number、NaN、负零或 fast-math 策略。对于正常有限数 x = sign*m*2^(k-52)，k<0 截断为零；k>=84 低 32 位为零；其余按 k 对 m 右移或取低 32 位左移，负号按无符号模 2^32 取反。指数特殊值返回零。论证依赖 IEEE-754 binary64 布局，非 Lean 精化证明。
- 同提交：已经由 boundedRing 证明容量的单形状平坦记录环，可在每函数逻辑后备空间保守上界 <=4096 B 时使用栈 AoS/SoA 数组；每次分配仍完整写入字段，原逻辑 len/身份及环游标保持，固定根槽不被瞬态游标覆盖；无需执行 grow/realloc/free。更大或未证有界的环保持原 heap/region 路径。ringStack:false 用于独立消融；元数据 ringStorage 区分 stack/heap。不是全调用栈上界，也不解决任意动态对象图回收。4 KiB 阈值是保守工程选择而非硬件成本最优解。
- ac662c1：增加栈/堆 ring 和 AoS/SoA 回归、262144 个 V8 原始 binary64 输入的实际生成 C 转换差分（每种实现一次，计划 524288 个结果）。17b7423：增加 ring-heap、legacy-u32 性能消融，某组计时失败不再抹去其他组的有效样本。

本地 AMD EPYC 9V74、Node v22.16.0、Clang 17.0.0 的独立转换实验：三组各 262144 输入（小数/常见整数、原始随机 binary64 位模式、宽整数/混合值），全部 786432 输入的旧实现、纯位级、混合实现均等于 V8 >>>0 oracle。12 次遍历每组输入、轮转 9 次样本取中位数，单位 ms：

| 输入分布 | 原实现 | 纯位级 | 混合（接入 AXS） |
|---|---:|---:|---:|
| 常见范围 | 6.156822 | 6.367299 | 6.043843 |
| 随机 binary64 | 31.625098 | 7.233421 | 20.451115 |
| 宽整数 | 58.020716 | 20.052215 | 35.111557 |

混合方案在两种宽输入分布约 1.55/1.65 倍转换吞吐；纯位级更快但常见范围略慢，本轮保留常见快路径。独立转换内核、同一进程测量，不是完整 AXS、PixiJS 或 V8/Bun/scriptc 性能比较。

通过连接器取得 94f9e55 的实际 region-graph.mjs，去掉 Node I/O import 后在 V8 隔离执行 compileGraphHIR，对人工 HIR 的滚动二根及固定首根两种程序确认 AoS/SoA stack 和禁用 stack 的 heap 计划，容量 2/3、固定根 0/1。将真实生成 AoS C 复制到本地，Clang -O1 -g -fno-fast-math -ffp-contract=off -fsanitize=address,undefined，84 个输入 x 2 函数共 168 个结果与 V8 一致，包括 10000000 次循环、分数、NaN、负零和随机输入；ASan/UBSan 与泄漏检查无报错。这里未运行 TS frontend 或 Rust CIR，也未运行本次新增的完整远端回归。原始复现脚本及结果随用户附件交付。

### 17.3 前瞻性 G3-E/F 及评价方法

7f60b81 后 2a61b26 固定 holdout-manifest.json：编译器检查点 94f9e55，随机种子 3831339033（提交后本地随机生成）。仅查看 Git 树元数据，不看源码内容或性能结果，抽取 WebKit/JetStream 固定提交的 12 个不同 workload 目录内 JS 文件、Remeda 8 个 TS、Immer 8 个 TS，记录提交/每文件 blob 哈希/抽样框。初版选择含 .test-d.ts 且 JetStream 目录分布不均；在任何源码获取或编译前修正筛选和目录分层，保留初版提交。此为前瞻性冻结样本，非第三方盲测、非代表全生态，也非官方 JetStream 分数。外部 TS 运行器完整检出上游仓库以保留相对依赖；未安装全部外部包依赖，单文件默认严格类型检查与实际项目 tsconfig 可能不同，诊断单列。

7d77038 / 5628908：新增 holdout.mjs、CI 调用及制品。8 类语义各 4 个生成程序（数值分支、别名合流、跨形状图、嵌套生命周期、自有数组、闭包、Map、异常），种子固定，32 程序均由本地相同模板生成后以 TS 5.8.3 strict/noEmit 检查，诊断 0；Node 22.16.0 运行得到 320 个普通 oracle（每程序 10 输入）与 12 个压力 oracle（6 类程序 x 100000/1000000 次循环）。仅 oracle 已执行；AXS 对该集接受率和性能未知。运行器记录 CIR/graph 各自编译/链接/差分结果；6 类压力测试对 V8/Bun AOT/scriptc/CIR/graph 按可用性逐次报告启动含 wall-time、RSS 原始样本，并对原生独立程序试验 64 MiB 虚拟地址空间限制，不把该约束与 V8 虚拟地址预留直接比较。源码集 28 + 生成集 32 = 60 个固定 case。开发集 run.mjs 同时修正 setup-failed 缺失分母和空输出被 Number('') 误当 0 的问题；新报告区分单纯编译和执行验证，并记录冻结后 src/crates/formal 是否变化。

### 17.4 当前阻塞与边界

5628908 的常规 CI 46346729652、独立可行性 46346729756、G3 46346729558 全部 completed/failure，所有 job 的 steps 均为 null；17b7423 的三条 workflow 也同样失败。不能确定是额度、runner 或其他平台问题；云端 sandbox 无法解析 github.com，用户本地终端连接未在线。当前无法完成全库测试和冻结外部源的实际 AXS 编译。此次真实源码优化已提交但待完整验收；仍以 f522f45 为最后全绿。G3-A/B 新源码覆盖、G3-C/D 完整差分、G3-E 长压力原生/RSS、G3-F 首次冻结测试结果均不可宣称完成；当前不能给出新 PixiJS、V8、Bun、scriptc 整程序加速结论。

下一轮先恢复 CI，按冻结 94f9e55 编译器树记录第一次 holdout 结果（不得根据它调参后重新称盲测），执行原有 G1/G2/G3 全量和新消融。继续以不同分配/回收场景、一般动态集合、跨函数引用 ABI、Rust CIR 集成、精确根边/年龄证书、WASM/addon、端到端精化为独立未完成验收关卡。没有引入追踪 GC/RC、静默 JS fallback 或应用名称特判。PR #3 未合并。

## 18. DEVLOG-010：CI 恢复、首次冻结泛化结果、回收与计算路径优化（2026-11-30）

### 18.1 旧任务验收与冻结基线
用户确认私有仓库 Actions 额度耗尽，将仓库转为 public。重跑 857f9a3：常规 CI 46346943570、独立性能 46346943530 全绿，G3 46346943473 实验完成但报告末尾因 manifest 的完整提交 SHA 拼写错误失败；日志已保存全部 case 和 stress 记录。G3_TEST 524982 组通过。3969452 只修正 compilerCheckpoint 为真实 94f9e55047ba947cd532e37f88957bcb7dc3823e，不改变语料或编译器。G3 46349164626 成功，取得冻结基线：12/12 JetStream JS 与 16/16 外部 TS blob 验证，均未接受（其中 10 个 TS 有类型/依赖诊断）；32 个合法生成程序中 16 个验证通过，graph 16、CIR 4，两者并集 16；零类型诊断。以后使用该集合的结果均标记为已观察语料复测，不能再称盲测。原开发集结果仍为 6/24 外部 TS 编译尝试、4/24 执行验证、7/12 反例、36/36 合法生成程序。

### 18.2 旧根读写不妨碍新区域回收
97d146e：graph backend 的 iteration mark 从禁止所有旧引用扩展为允许读旧对象和标量字段修改；如涉及旧引用，禁止所有引用字段赋值及外层引用变量重绑；条件中不允许分配。独立 audit 对循环入口词法绑定、引用写和分配重新遍历，不信任 planner 的 local/used 结论。若旧根未参与，保留原隔离规则。通过旧前缀闭合保证回滚安全；未建立 JS/C 端到端形式化精化。readOnlyMarks:false 为消融。7104bb6 添加 AoS/SoA 与开关矩阵、ASan/UBSan/LSan、标量修改和跨域别名逃逸反例；首次 CI 因测试 C 驱动的换行转义失败，5c8d65c 修复后 CI 46349601301 全绿。G3_TEST 525102；100000 次嵌套循环：峰值保留行 400001 -> 3、后备容量 4194304 -> 256 B；标量修改 100001 -> 2、1048576 -> 256 B；旧引用嵌入新对象 100001 -> 2、2097152 -> 512 B。引用逃逸反例不插入新回滚；外层重绑例由原有 age ring 保持两槽。后备容量不等于 RSS。

828a199 的同机独立压力消融 CI 46349648518，AMD EPYC 7763，1000000 次 nested-lifetime，中位 wall ms（含进程启动）和 RSS KiB（各三进程）：
| 模式 | wall ms | RSS KiB | 原生 64 MiB AS 限制 |
|---|---:|---:|---|
| V8 | 59.212 | 54616 | 不适用 |
| Bun AOT | 44.061 | 46056 | 不适用 |
| scriptc | 23.311 | 1944 | 不适用 |
| CIR | 19.897 | 1716 | 通过 |
| graph 关闭新规则 | 81.903 | 103328 | 分配失败 |
| graph 自动 | 19.789 | 1852 | 通过 |

所有已运行结果与 V8 oracle 一致；同机消融为约 4.14 倍 wall 吞吐、RSS 减少约 98.2%。这只是该负载；不是普遍性能保证。a7965a4 的 G3 46349829519 复验仍通过（graph 19.172 ms/1844 KiB、关闭 75.732 ms/103456 KiB）。一般跨形状引用图仍可能线性增长，外层根写入/动态逃逸不由本规则解决。

### 18.3 主 CIR 精确余数
1157797 将 % 与标量 %= 从 TS frontend、Rust lower、CIR checker、解释器接入 LLVM。新增 number_rem.ll：对 NaN/Infinity/零除数返回规范 NaN，对有限 x 和无穷 y 返回 x，保留负零；整数 fast path 只在 0<=abs(x)<=2^53、1<=abs(y)<=abs(x) 且 roundtrip 确认整值时做 urem；其他使用 binary64 有效数及指数归约，直接构造精确浮点结果，无 JS/GC/libm import。a7965a4 将逐位归约替换为 11-bit 分块：r<m<2^53，因此 r*2^k<2^64（k<=11）；重复取模保持同余，最大指数差 2097，最多 191 次分块。未用 fast-math。独立本地 Clang17 WASM 验证原始及分块各 600289 个 JS 差分，零错误且无 import；原始原生共享库对 Python math.fmod 100196 组差分通过。单机本地微基准（65536 输入 x4 遍历，9 样本轮转中位 ms）：
| 输入 | 逐位 | 分块 | libm |
|---|---:|---:|---:|
| 常见整数 | 1.7895 | 1.7781 | 1.8600 |
| 常见分数 | 6.4209 | 3.1132 | 1.7163 |
| 随机 binary64 | 271.183 | 28.8483 | 27.6944 |

分块对宽分布约 9.4 倍吞吐，常见分数仍慢于 libm；独立内核不是完整 AXS 性能。a7965a4 的常规 46349829567、G3 46349829519、feasibility 46349829537 全绿；CI math 600900 组（含 Native/WASM/CIR/JS）、G3 525102。复测生成集 20/32（CIR 8、graph 16），新增四个 owned-array 全部执行验证；28 外部文件仍 0 接受，10 个 TS 诊断。闭包、Map、异常仍拒绝，不能声称完整泛化。1000000 次 owned-array 压测 CIR 126.525 ms/1716 KiB、V8 1032.358 ms/56128 KiB、Bun AOT 91.237 ms/47404 KiB、scriptc 88.084 ms/2640 KiB；CIR 通过 64 MiB 限制，但速度仍慢于 Bun/scriptc。PixiJS pow2 3.874 ms vs V8 .906/Bun .920/scriptc .740，仍明显落后；distance 1.225 vs .904/.922/.906。计算特化的真实收益不等于消除全部差距。

### 18.4 局部长度别名证明（待验收）
0c907bf：主 CIR induction 增加 exact length definitions，所有达到定义均须是 [0,4096] 的整数常量/Select/slot load，循环依赖和未知值保守拒绝；在分配时读取的长度 slot 与循环界限来自同一未改动 slot，检查中间 slot 写、对象释放/重分配及循环内写；前向证明 bound load 可 fptosi 为 i32，反向复用已有初始化/步进规则。仅适用同一结构块可证明情形。增 45 组 JS/优化 Native/基线 Native/WASM/CIR 对照，分数、修改、未知参数和循环内修改必须保留检查。CI 46350178311、G3 46350178339、feasibility 46350178370 已启动，截至本节撰写尚未全部完成；不声称此次长度优化全绿或加速。最后完整验收代码基线 a7965a4。未合并 PR #3、未发 release。下一轮先核对这些 run，再扩展真实源覆盖（依赖/语义分开）、通用跨形状生命周期、图后端与 Rust CIR 集成以及数值热点；冻结集后续结果只用于复测。

### 18.5 长度证明首轮失败与修正
0c907bf 的 CI 46350178311：Windows/Lean 成功，Linux 在新增 branch 用例预期整数比较的 IR 断言失败（未触发优化，并非已观察到语义错误）。分析实际 LLVM 发现 join/loop lowering 将逻辑长度跨多个 slot 复制，不能以物理 slot 相同作为充分识别条件。58c3eea 改用 LengthFlow must-equality：从同一 OwnedAlloc 的已证精确整数长度 SSA 建立 token，SlotInit/Store/Load 传播，Select/Join 取交，Loop 从入口状态下降求不动点，未知定义删除事实，复杂控制退出或超过预算拒绝。分配点重新分配/释放仍拒绝，正向 guard 的长度 token 必须在所有迭代有效，反向初始化的 SSA 必须与该 live allocation 对应。不是基于 profile/猜测的等值，也未建立机械精化证明。最新 CI 46350558459、G3 46350558482、feasibility 46350558492 已启动，尚未验收；最后全绿仍为 a7965a4。此前 18.4 的 0c907bf 待验收状态由本节取代。

## 19. DEVLOG-011：双代对象图区域、标量闭包提升、数组同机消融（2026-11-30）

### 19.1 上轮验收
58c3eea 的 CI 46350558459、G3 46350558482、feasibility 46350558492 均成功；45 组长度别名专项差分通过，G3_TEST 525102，math 600900。G3 冻结集复测 20/32，外部文件 0/28。百万次 owned-array 压测 CIR 21.690 ms / 1716 KiB RSS，Bun 48.415 ms / 47604 KiB，scriptc 58.259 ms / 2608 KiB，V8 894.552 ms / 56388 KiB（各三进程中位数，含启动；不同 runner 不直接用于消融）。

### 19.2 封闭双代引用图
c6a3a6f: graph backend 增加 closedGenerationRing。单循环、每种形状一个无条件直接分配、所有外部引用根初始化为 null 并在每轮无条件刷新到本轮 fresh 引用或 null，引用字段只允许在 fresh 接收者上写入同代 fresh 引用或 null；禁止跨代引用初始化、对旧对象写引用、条件保留、提前跳过刷新、未分类引用绑定、内联 helper 和其他潜在引用副作用。标量读写可作用于两代。类型与 definite-assignment audit 先执行。每形状容量两行，合计 <=4096 B 时栈后备，否则堆后备，保留图句柄 null/extent 检查。generationRing:false 独立消融；原单形状 age ring 保留。CI 46351826872 / G3 46351826865 / feasibility 46351826882 均成功。六种程序（两个正例四个反例）、AoS/SoA、关闭/栈/堆、6 输入共新增 216 组 sanitizer 差分；G3_TEST 525318。10 万次 cycle 和 alias-cycle 的峰值行数 200000 -> 4，后备容量 2097152 -> 32 B（受不可观测字段裁剪影响，不是进程 RSS）。四种不满足条件的反例均未启用新优化且正确执行。

同一 G3 runner 的 million mixed-shape：
| 模式 | wall ms | RSS KiB |
|---|---:|---:|
| graph 自动 | 7.630 | 1912 |
| graph-no-generation-ring | 18.436 | 25372 |
| V8 | 48.063 | 54720 |
| Bun AOT | 24.759 | 45844 |
| scriptc | 71.014 | 2580 |

同机 2.42 倍吞吐，RSS -92.46%；两种 graph 均通过 64 MiB AS 限制。0b4d4c9 的 interleaved 同机复测 graph 9.967 ms /1880 KiB，关闭 21.658 ms /25256 KiB；结果方向一致。对于已证封闭的固定大小对象代，区域后备空间为 O(1)，不能推广至任意引用图；不引入 GC/RC。0b4d4c9 同时增加 Lean ClosedGeneration.reachable_recent / reused_generation_unreachable，CI 46352146400 的 Lean 与完整常规 CI 成功。抽象证明只覆盖根年龄及同代边闭包推出不可达，不是 HIR 判定器/C 实现的精化证明。

### 19.3 无逃逸局部标量闭包
0c19aa6：TypeScript frontend 增加局部 const arrow lambda lifting。闭包只允许在声明后直接调用，参数/返回/捕获为 number/boolean（表达式或单 return），捕获读取在实际调用时发生，显式参数先求值；合成非导出 scalar helper，保留可变捕获的绑定语义，不创建闭包对象。拒绝引用捕获、函数身份观察、别名、嵌套闭包调用、动态调用、异步和可变函数绑定。当前仅标量外层 ABI。CI 46352004556、G3 46352004490、feasibility 46352004506 均成功。五个正例 45 组 Native/graph/WASM 对 V8 比较，五个拒绝反例，G3_TEST 525363。冻结语料复测（非新盲测）24/32 合法生成程序通过，CIR 12、graph 20，四个闭包程序在两条后端各通过 10 输入。外部 0/28、其中 10 TS 依赖/类型诊断不变；Map、异常仍不支持。首次冻结基线 16/32、上一轮 20/32；不能把已观察语料复测说成普遍兼容率。

### 19.4 数组及图消融
0b4d4c9 在 G3 stress 中新增 cir-no-induction（同时关闭 zeroElision）、cir-no-zero-elision，并按轮次交错三组进程采样，严格保留失败与 RSS 检查；不改变生成源码或冻结分母。G3 46352146397 成功。
| million owned-array | wall ms | RSS KiB |
|---|---:|---:|
| CIR 自动 | 40.846 | 1716 |
| CIR 关闭整数归纳与初始化消除 | 125.931 | 1716 |
| CIR 只关闭初始化消除 | 48.072 | 1716 |
| V8 | 1053.255 | 56208 |
| Bun | 86.554 | 47844 |
| scriptc | 87.856 | 2624 |
所有列出的进程结果一致，CIR 三组均通过 64 MiB AS 限制。联合优化约 3.08 倍吞吐；在整数归纳开启时初始化消除另有约 1.18 倍吞吐收益。不同 runner 的绝对时长有波动，结论以同机为准。最新 0b4d4c9 feasibility 46352146404 尚未完成于记录时。

### 19.5 固定分配批次推广
1ecf7be 将每代每形状单对象限制放宽为固定分配批次；每形状 k 个无条件分配，环容量 2k，k<=32；各形状独立游标，即使交错分配也只覆盖两轮前的对应槽位。栈预算按不同形状总容量计算；新增同形状循环引用和三对象两形状交错分配测试，预期 4/6 个峰值行数，AoS/SoA、栈/堆/关闭、6 输入共 72 组差分。当前 CI 46352415549、G3 46352415575、feasibility 46352415588 正在运行；不能视作通过。最后已确认三套流水线全部绿的代码版本为 0c19aa6，0b4d4c9 常规及 G3 已绿。PR #3 未合并。后续重点：真实源码依赖闭包与语义覆盖、一般跨代生命周期/动态集合、图后端与 Rust CIR 统一、针对 PixiJS 等真实算术热点的静态优化。

## 20. DEVLOG-012：固定批次验收、热运行性能与来源证明（2026-11-30）

### 20.1 固定批次完整回归
1ecf7be 的 46352415549 / 46352415575 / 46352415588 全绿，G3_TEST 525435。10 万次同形状循环图峰值 200000 -> 4 行、4194304 -> 64 B；异构交错图 300000 -> 6 行、6291456 -> 96 B。冻结集复测 24/32，外部 0/28（10 个 TS 依赖或类型诊断）。
G3 46352415575 AMD EPYC 7763，百万次 stress 中位 wall ms（含进程启动）：numeric-branch V8 40.781 / graph 19.114；alias-join 57.121 / 10.474；mixed-shape 55.677 / 9.451；nested-lifetime 57.836 / graph 18.661；owned-array 996.311 / CIR 39.369。mixed-shape RSS 54724 -> 1844 KiB（V8 vs AXS）。预热计时：rolling-two V8 .904387 / AXS .370303；rolling-three 1.058375 / .563354；retained-root .914480 / .370733；PixiJS pow2 .917616 / 3.862419；distance .912416 / 1.225131。后两项仍慢于 V8。此 mixed-shape 仍为每形状单次分配，不是多对象固定批次专项。

### 20.2 固定批次独立热运行对照
90e4975 新增 batch-same-shape、batch-interleaved 及 axs-no-generation 消融，不修改冻结语料。G3 46353179897 成功，AMD EPYC 9V45 / Node 22.23.5 / Bun 1.4.5 / scriptc 0.4.17 / Clang 21.1.8，200000~200006 迭代；三个独立进程，每进程 8 次预热、12 次正式计时，轮转引擎顺序、每次结果与 V8 精确一致，RSS 单独测量。
| 模式 | same-shape median ms | RSS KiB | interleaved median ms | RSS KiB |
|---|---:|---:|---:|---:|
| V8 | 1.9130855 | 55616 | 2.1334735 | 55380 |
| AXS auto | .388021 | 1856 | .470942 | 1836 |
| AXS no-generation | .2981255 | 8116 | 6.4127795 | 16336 |
| AXS ring-heap | .326904 | 1824 | .5244225 | 1836 |
| Bun AOT | .860856 | 47768 | 1.2853275 | 47972 |
| scriptc | 4.376648 | 2312 | 6.142291 | 2284 |
无缺失引擎。AXS 对 V8 热运行吞吐 4.93x / 4.53x；对关闭代复用，同形状耗时增加约 30.2%，RSS 降低 77.1%；异构交错吞吐提升 13.62x，RSS 降低 88.8%。不同机器绝对时间不直接比较。该退化需研究成本模型或更低开销的代槽位索引；不能采用无界内存增长作为默认解。固定批次属于自行构造的测试，并非标准 JS benchmark。

### 20.3 下一阶段：引用来源分析（尚未验收）
e705c43 增加 provenanceRollback：循环入口 OLD（含 null 与已存在对象）/ YOUNG（本轮分配对象）/ UNKNOWN（并集），局部引用赋值传播，分支按位并集，旧对象字段读取保持 OLD 的前提是旧前缀始终对引用边封闭。引用字段写仅在目标 definitely YOUNG 或值 definitely OLD 时可证明不破坏封闭性；禁止外部引用根重绑、嵌套循环、内联副作用、条件分配等无法证明的情形。audit 在实际词法入口根上重放同一证明检查器；非独立算法或端到端精化。provenanceMarks:false 可关闭。1a756b7 新增 fresh-cycle / branch-alias / old-to-old 正例及 uncertain-target / old-deref-write 反例，2 布局 x 2 开关 x 6 输入 x 5 程序 = 120 个计划 sanitizer 差分；尚未确认结果。CI 46353390001 / G3 46353389888 / feasibility 46353389908。
8994d31 增加两组手写 C 固定区域参考实现，以相同 Clang -O3、禁 fast-math 和 FMA contraction、相同 driver 热运行对照，C 实现使用手动双代复用而非 malloc/free，不能代表所有 C 实现；同时加入两组 provenance 热运行消融。尚未取得结果。下一步验证检查点，扩展跨代与动态集合分析；尚无通用 GC-free 动态引用图方案。PR #3 未合并。

## G11：自动程序分区与混合执行（2026-11-30）

完整设计、命令、测试协议、真实数据及边界见 [G11-RESEARCH.md](G11-RESEARCH.md)。G4/G5–G9 与 G10 的专题数据另见 [G5-G9-RESEARCH.md](G5-G9-RESEARCH.md)、[G10-RESEARCH.md](G10-RESEARCH.md)。

G11-A：自动提取闭合标量函数及同模块调用组，CIR/Graph 原生化，原函数体保留动态回退；callee 绑定身份守卫；相对 ESM 模块图与字面量动态 import 保留模块边界。
G11-B：Node-API/C ABI、Float64Array 批量零拷贝、规范 fresh output map 循环融合，另有实际 QuickJS 静态链接的独立可执行文件。QuickJS 动态代码不算原生覆盖。
G11-C：训练期选择 CIR/Graph、joint、integer/profile、LocalGC、批量及 PGO；独立子进程测量、低收益拒绝、RSS/体积/构建成本近似平局决策。
G11-D：partition CLI O0–O4，O2 默认有效 Profile 复用，O4 明确训练；保留旧编译命令语义。

首个完整 run 46366904863 成功：42 次语义检查，30/30 构建，210/210 整程序配置/输入正确，O2 分布内 1.15181x V8，分布外 1.14825x；O3 1.17429x/1.05280x；O4 .95956x/.95791x，O1 .38497x/.39885x。QuickJS run 46367395393 独立宿主与混合运行通过 9 组完整程序/输入；mixed-dynamic 相对 V8 1.206x，相对 QuickJS 28.577x；多态分布变化明显落后。d88d017 最新修正仅在存在规范批量调用点时测量 batch，降低构建浪费；最新 run 46367935886 的语义门禁及 QuickJS job 已通过，整模块复测尚需读取完成日志。未合并 main，无 AI API 调用。通用引用 ABI、任意基本块分区、全量 npm/标准 benchmark 支持未完成。

最终验收更新：d88d017 对应 46367935886 的 study/quickjs 全部通过；44 次语义检查，30/30 构建，210/210 配置输入精确一致。O2 分布内/外 1.21518x/1.19383x，O3 1.58334x/1.33452x，O4 1.60026x/1.33010x，O1 .38942x/.40417x。真实 d3-array 四文件及驱动共五模块，9 组配置/输入通过但 0 native、无加速。QuickJS 9 输入通过；mixed-dynamic 20.11x vs QuickJS、.959x vs V8，前一台机器的 V8 胜出未在此复现。完整数据见 G11-RESEARCH.md。未合并 main。


## G12–G14：纯原生计算内核与 SDK（2026-11-30）

详见 [G12-G14-RESEARCH.md](G12-G14-RESEARCH.md)。不新增 QuickJS 路径或 AI Harness。G12 实现受限内部引用循环、原生数值哈希 Map/Set 与有限可选数字字段；G13 实现纯数值独立行的 SoA ABI、严格浮点向量化、有限整数性固定点检查；G14 实现 checked C ABI、宿主静态/共享库、WASM、freestanding 跨目标静态归档、owned buffer 跨调用状态。G16/G17 方法用于本轮验收，不声称整个后续阶段完成。

最新代码 1290af1，run 46373941065 native/proof/Linux SDK/Windows SDK 全通过：Rust 23/23，语义118/118、随机288/288、定向12/12原生正确且无追踪GC，4个伪造Map ID拒绝，SDK累计127检查。macOS取消；Android/iOS仅归档验证，Linux AArch64 QEMU实际执行。此前完整冻结语料复测55/99、56/72，外部TS3/24、JS0/12、Octane0/15，与前一轮激进配置覆盖相同。最新冻结语料 job 尚未结束。Aevia 原始函数 524288 行 V8 25.849ms / AXS 33.963ms / 关闭归纳37.608ms，完整几何 V8 .736ms / native traversal 2.510ms，精确但慢。SoA同机52万行4.57x V8、1.34x AoS。通用引用ABI、任意动态对象、GC自由任意逃逸、真实热点加速、移动真机链接、完整形式化编译器证明尚未完成。未合并main。


## G18–G29 / R2：融合研究与工程路线（2026-11-30）

用户明确科研服务于覆盖率和性能，不为科研而科研；保留 G18–G29 主线，R2 假设按需嵌入。三份自包含 HTML： [工程原案](AXS-G18-G29-Engineering-Roadmap.html)、[R2 科研原案](AXS-R2-Research-Prototype.html)、[正式融合方案](AXS-G18-G29-Integrated-Plan.html)。原始 OwnerScript 的严格模式禁止追踪 GC 和运行时 RC；PRF-II/HTE/RBS/JRRS-II/PAC-II 为待证研究候选，未宣称原创或已证。G15 和 QuickJS 暂停；G16/G17贯穿。Aevia 仅作为 G29 独立终验，完整 Scene Engine SDK，V8 吞吐 60% 下限/80% 目标；不特化。G18 首先共享语义 schema、CFG、may-effect 和验证入口；研究成果有证据才驱动优化。当前此提交仅文档，下一提交为 G18 首批代码。

### G18.1 实际开发检查点

- 612486e：新增 src/semantic.mjs，共享 HIR v1 op schema、词法 binding/category 与调用 arity 检查、statement CFG（含 break/continue/return 和保守 may-fail 边）、直接/传递 may-effect 固定点和 callsite 实参绑定。CIR 与 Graph API 的 semanticAudit:true 可选接入；默认行为不变。CLI: node src/axs.mjs semantic FILE --out build/semantic.json；Graph 特性使用 --backend graph --dynamic-maps on --optional-records on。摘要不代表完整 HTE、引用 SSA、类型/definite-init、语义保持或回收证明，不授权任何内存优化。
- 46379616258 / 141715301550 已通过：43 项检查、6 个非法 HIR 负例，CIR/Graph 原生结果对照、CLI、递归 effects 和既有 npm run test:ir。仅针对上述检查点。
- 625ed14：冻结 benchmarks/native-kernel/shard-01.json，24 定向 authored + 3 独立上游源码驱动（d3-polygon、robust-predicates、d3-quadtree，均 commit 固定），6 输入；CIR-first / Graph fallback 是原生后端选择，不是 JS 回退。全部失败保留分母。不是 230 项完整语料、不是上游全套测试，也不宣称有代表性。run 46379909907 新 corpus 与语义复测已启动，记录时未完成。
- 下一步 G18.2：扩展 SIR 值/引用/类型契约与可重放的独立语义校验，再逐步实现跨函数对象 identity/alias/escape 的 HTE 摘要；以真实失败类别推动 G19–G21。没有新增 AI/QuickJS 依赖、没有为 Aevia 特化、未合并 main。

首轮 corpus 46379909907：27 个单位，26 oracleReady、10 native/strictCorrect（24 authored 中 10，3 real 中 0），CI 因 robust-predicates 缺少其官方生成的 esm 文件而失败；另 tagged-union fixture 缺少类型别名分号，前端报 TS1005。保留 v1 commit 625ed14 和原始日志，v2 仅修分号及运行 pinned upstream compile.js，不更换/删除样本、不修改业务算法、不调整输入。复测未完成前不得把 10/27 当作已校准基线。

## G18–G20：语义接力、二进制视图与动态向量（2026-11-30）

### 接力基线

按正式融合方案执行，未重启 G15 或 QuickJS，也未针对 Aevia 特化。接力时远端 feat/verified-ir 已推进至 75940d4，晚于上传的 DEVLOG；以实际代码和 CI 为准。G18 HTE 已有分配点 may-provenance 摘要（不是实例、强更新、逃逸或回收证明），G19 已有受限 class，G20 已有有限键、窄类型数组、非逃逸数值向量。75940d4 的 G18 run 46383182453 双 job 成功：semantic 43（6 负例）、HTE 10、class 75（5 负例）、finite keys 50（2 负例）、narrow arrays 311（3 负例）、vector 93（3 负例）。首个已校准的 shard v2 为 27/27 oracleReady、14/27 strictCorrect（authored 14/24，real 0/3）、P60 13/27、P80 12/27。此前 10/27 为旧未校准基线，不混用。固定 27 个单位，未增删或改写冻结源码、输入和分母。

### 本轮真实提交

- cbbd486：CIR 的固定非逃逸 DataView，支持 signed/unsigned 8/16/32-bit integer get/set、常量合法偏移和字面量 endian（默认 big-endian）。以现有 verified typed-array 存储表示字节，每个物理槽为 binary64；写值先计算一次并 ToUint32，再按 256 的幂拆字节，读值加权重组并执行符号转换。沿用 CIR 检查，无新增可信原生内存指令。Graph 调用图加入 vec_reduce 隐式调用边，拒绝伪造递归 reducer。首轮 46384405852 因 frontend 局部 view 与原 packed record 变量重名失败。
- acee9b7：Graph 本地 dense numeric vector 支持直接 for...of，读取实时 length，取值后、执行循环体前递增迭代索引，因此 continue/break/return 和循环体 push/pop 保持受限 JS 语义。多参数 statement push 先求值全部实参再逐个写入，零参数为 no-op；允许丢弃 pop/reduce 结果。增加 ASan/UBSan 差分和伪造递归 reducer 负例。46384603612 仍受上述语法冲突影响。
- 1410897 修复重名；46384683433 corpus 15/27，narrow 460 检查通过，但 Graph 不支持 eval statement，vector job 失败。e409406 暴露 --native-vectors on 至 graph、semantic --backend graph 及 Graph SDK，默认关闭；46384825497 仍复现 eval 问题。ea50df6 将丢弃结果降低为已有标量临时变量形式，修复该问题。
- ea50df6 对应 [G18 46384957150](https://github.com/aquaori/AxiomScript/actions/runs/46384957150) 双 job、[常规 CI 46384957276](https://github.com/aquaori/AxiomScript/actions/runs/46384957276)、G10 46384957143、G11 46384957275 均确认成功。G18 narrow 460（4 DataView case，8 负例），vector 187（4 负例、CLI、ASan/UBSan）。冻结 shard 15/27，P60 15/27，P80 13/27。其他研究流水线未全部核实完成。
- 1b5f437：共享 ArrayBuffer 多个固定 DataView slice 引用同一物理 backing binding；支持固定 byteOffset/byteLength、默认剩余长度、零长度视图、相互重叠写读、正负整数及大小端交叉。编译期验证 slice 及每次访问界限。非逃逸约束，仅允许受支持的构造与访问，拒绝动态偏移、浮点 DataView 方法、非受控引用逃逸、共享/可伸缩 buffer 等。沿用 --narrow-arrays on / narrowArrays:true。

### 当前验收与证据范围

[最新 G18 46385149350](https://github.com/aquaori/AxiomScript/actions/runs/46385149350)，1b5f437，semantic 141733492741 与 corpus 141733492157 均成功。narrow arrays 572 检查，7 类型、7 DataView case、12 负例，Native/WASM；vector 187 检查、4 负例、ASan/UBSan；HTE 10、4 rounds、216 work。既有 G18 测试及 npm run test:ir 随 semantic job 通过。最新 shard：

| 指标 | 接力基线 75940d4 | 1b5f437 |
|---|---:|---:|
| oracleReady | 27/27 | 27/27 |
| strictCorrect | 14/27 | 15/27 |
| authored strictCorrect | 14/24 | 15/24 |
| real strictCorrect | 0/3 | 0/3 |
| P60 | 13/27 | 14/27 |
| P80 | 12/27 | 13/27 |
| narrow checks | 311 | 572 |
| vector checks | 93 | 187 |

最新 family：math 2/2、graph 2/2、object 3/4、collections 4/6、string 0/2、binary 3/4、control 1/4、real-geometry 0/2、real-graph 0/1。15 个成功计时单位几何平均 5.1835738879x V8，只描述这一已观察小样本，不能外推至真实模块。不同 runner 的 P60 波动不视为确定性能提升。已校准分母仍为 27，不是完整 >=230 独立语料。1b5f437 的常规 CI 46385149509 及其他研究流水线在记录时仍运行，不能声称所有流水线全绿。

### 尚未完成及下次接力

优先解决真实源码进入前端的问题（d3-polygon、d3-quadtree 的 JS implicit-any 等诊断，robust-predicates 的声明文件遮蔽实现与模块解析），不得通过跳过类型/绑定验证、改业务源码或降低 oracle 标准制造覆盖率。再推进有限 discriminated union、字符串、动态集合及 G21 一般控制流；补充 G18 类型与 definite-init、跨调用引用摘要的独立可重放检查，按证据驱动 PRF-II/RBS/JRRS-II/PAC-II。当前 DataView 是固定局部整数视图而非完整 ArrayBuffer ABI，binary64 byte 槽未做真实 byte-packed 性能优化；vector 仅非逃逸数值 dense 数组、无通用稀疏/对象元素、任意迭代器或副作用 reducer。尚无一般异常语义、任意动态引用回收证明及 G29 Aevia Scene Engine SDK 终验。未新增 GC/RC、AI/QuickJS 路径，未合并 main、未发布 release。用户本地终端连接未在线，本轮使用 GitHub Actions 实际执行测试，不声称本地全量测试。

## G18–G20：闭世界真实源码、受限对象模型和冻结综合测试（2026-11-30）

- 6c06052：相对运行时 JS/MJS 源解析、静态 re-export barrel、匿名默认函数；实现必须检查，不相信 .d.ts 代替执行体。
- 5a11d57：共享 CFG definite-init 和不可变绑定检查、调用点验证；不是回收证明。
- f64be51：局部不可变标量 discriminated union，有限标签、统一布局和 narrowing，拒绝未验证读取与逃逸。62c040e：独立具体堆执行 E3，128 程序、512 执行、3924 实例、23024 事实、512 注入遗漏检测；64 unknown targets 保守匹配，未证明一般可靠性。
- 7159161：inferJS opt-in，直接调用实参推导 JS 参数、虚拟 JSDoc、重复严格 checkJs，保留原始源码 hash。4f0a961：数值向量稳定排序、短数组插入排序/长数组归并，非逃逸 scratch，NaN 显式拒绝。
- 142f6b3：闭世界可达切片、函数 var hoist/definite-init、逗号语句和 while 前置自增；首次回归暴露同一行 JSDoc 与非法重复声明测试。7b3267e 修正并加入 denseArrays opt-in、嵌套定长引用数组与动态索引界限、Math.hypot。首次回归发现相同长度不同元素类型的布局冲突，2182ae8 修正布局键并限制死代码诊断例外。新 API 特性默认关闭，尚未完整暴露 CLI/SDK。
- bdab4ee：G20 当前特性冻结评估配置，不改变语料。初轮 55/99、54/72，发现声明解析回归；83baedb 恢复声明模块类型解析和冻结 CIR-first 规则。be566fe 仅修正 scalar ABI 回归测试 fixture（原测试使用类型别名参数被正确拒绝）。最终 [G18 46394662533](https://github.com/aquaori/AxiomScript/actions/runs/46394662533)、[CI 46394662440](https://github.com/aquaori/AxiomScript/actions/runs/46394662440)、[G20 46394662431](https://github.com/aquaori/AxiomScript/actions/runs/46394662431) 均成功。
- 最终 G4 56/99（P60 43、P80 37、GM 1.507×），G9 56/72（P60 45、P80 41、GM 1.507×），native shard 18/27（P60 17、P80 16、GM 5.759×）。真实 d3-polygon 3.153×；G4/G9 外部源码 4/36，全部慢于 V8；Octane 0/15。完整统计、失败类别、研究边界及 CI 证据见 [G20-Evaluation-2026-11-30.md](G20-Evaluation-2026-11-30.md)。
- G18 semantic 139 checks (30 negatives), HTE 10 + E3, class 75, finite keys 91, narrow/DataView 572, vector 258, IR regression passed. 历史矩阵及 Aevia 复测详见评估报告；macOS 取消、部分重复历史任务尚未结束，不声称全部平台或所有重复流水线通过。未合并 main 或发布 release。

## G21: Scene-driven development and V8 performance milestone (2026-11-30)

User revised the stopping contract: Scene restoration and corresponding throughput 50/70/90/100%, independent real-source coverage 50/70/90%, or major verified V8 performance progress. Operational floors relative to 0.60× V8 minimum: 0.30/0.42/0.54/0.60×; 0.80× stretch. See [Scene-Driven-Development.md](Scene-Driven-Development.md). This round stops at the performance condition only.

- d3c7372: freeze original Aevia 8e2f00b source/spec blobs, project callable census and V8 oracle. Initial 4/70 linked entry probes.
- c678704: generic opt-in projectRoot/projectConfig, scope-checked alias/runtime dependency graph, ordered inert constant initialization, defer unreachable unsupported declarations only when safe. First Scene project-mode run 0/70 due to ambient vite/client resolution. f36faac corrected compiler host current directory, addon link path for record arrays, and separated compiled vs linked; 9/70 linked.
- bcd2523: first exact guarded signed constant remainder experiment; numeric slowdown blocked promotion. eb13a5a: magnitude and integral propagation / bounded exact subtraction; second experiment improved closure and control but regressed numeric (0.909→0.813×); remained opt-in. 1c6c683: nonnegative fixed point and unsigned guard, third 36-case ablation 36/36 robust faster, GM +81.6%, 334164 exact comparisons.
- 9697a08: differential execution of six original Scene internal functions using actual project types/source; 12512/12512 exact. Pinned source audited: 17 production modules, 312 callable units, 70 probes, 242 unprobed; original V8 tests 87/87, no whole Scene native restoration or throughput measurement.
- ea7713e final conservative default: proof-backed nonnegative remainder only, unsupported/unproven cases original IEEE helper. [Matched 84-case 46405478994](https://github.com/aquaori/AxiomScript/actions/runs/46405478994): 84/84 correct, 72/72 specialized robust faster, 66/84 >= V8, 1.452→2.395× GM (+64.9%), 556940 exact differential checks. [G18 46405479020](https://github.com/aquaori/AxiomScript/actions/runs/46405479020), [G20 46405479037](https://github.com/aquaori/AxiomScript/actions/runs/46405479037), [Scene 46405479007](https://github.com/aquaori/AxiomScript/actions/runs/46405479007), [regular CI 46405479206](https://github.com/aquaori/AxiomScript/actions/runs/46405479206) all passed. G4 56/99 P60 50 P80 50 GM 2.283×; G9 56/72 P60 50 P80 47 GM 2.085×; native shard 18/27 P60/P80 17 GM 5.315×. External 4/36, shard real 1/3, Octane 0/15 unchanged. Cross-run ratios not causal; use matched ablation.
- Full result, limits and continuation: [G21-Scene-Performance-2026-11-30.md](G21-Scene-Performance-2026-11-30.md). Next: fresh aggregate/tuple output and tuple input ABI, scalar math intrinsics, persistent class/reference state driven by actual Aevia failures. No source rewrites, no Aevia specialization, no GC/RC/interpreter, no merge/release. User local terminal offline; GitHub Actions executed all named runs. Other duplicate/legacy workflows not asserted all green.

## G22 aggregate and persistent-state checkpoint (2026-11-30)

- [Detailed report](G22-Scene-Aggregate-State-2026-11-30.md). Verified compiler 1874280: [G18](https://github.com/aquaori/AxiomScript/actions/runs/46411999794) and [Scene](https://github.com/aquaori/AxiomScript/actions/runs/46412000167) passed. 16 original callables, 32087/32087 exact single-function cases; five batch groups validated. Packed resident 14.05–27.85× V8; packing-inclusive 0.49–3.66× (3/5 faster); no claim of whole-engine acceleration. Original DirtyRegionSet four methods, 12288/12288 state assertions, whole tested class ratio 0.224× V8; independent persistent fixture 3080 checks. Frozen census 9→19/70 links, 312 total callables. No 50% restoration or independent real-source coverage milestone. Prior G20 frozen coverage 56/99 and 56/72; native shard 18/27. Latest follow-up 3044f98 exact shape/splice and repair test fixture changes, CI not all confirmed at report time. Next inspect actual CI, extend persistent heterogeneous collections and measure stateful boundary fusion. No GC/RC, interpreter, Aevia specialization, main merge or release.

## User milestone clarification (2026-11-30)
Only the three original milestones apply. Scene Engine restoration AND performance targets 50/70/90/100%; reliable real-source semantic coverage 50/70/90%; or an absolute increase of at least 0.3× V8 throughput on the same module/data structure/TS capability and same cost/semantic scope vs the prior implementation. New persistent class/compile entry support is progress only, not a stop gate. Interim updates are permitted without ending development. Latest 3044f98 G18, Scene, ordinary CI and G20 frozen jobs all passed. Continue without redefining milestones.

## G22 matched aggregate ABI performance milestone (2026-11-30)

- [Report](G22-ABI-Performance-2026-11-30.md). User's ONLY stop gates: Scene restoration+performance 50/70/90/100%, reliable real-source semantics 50/70/90%, or same-scope module/data structure/TS capability throughput increase >=0.3× V8. No additional gates. [Intel paired run](https://github.com/aquaori/AxiomScript/actions/runs/46414976936) and [AMD paired run](https://github.com/aquaori/AxiomScript/actions/runs/46415326816) passed; same original five resident aggregate batch inputs and outputs, LTO off/on, GM 21.034→29.565 (+8.531×) and 23.667→33.806 (+10.139×), respectively. All five deltas exceed 0.3× on both CPUs; 71/75 and 75/75 timing round wins; 1,271,455 and 1,296,031 differential assertions across measured scopes. This fulfills the localized performance gate only; pack-inclusive GM +0.024/+0.036, ordinary facade and full DirtyRegionSet still below gate. No claim of full Scene throughput/restoration. G18 at 4bff3a7 and c99e7ff both green; 894 aggregate/6955 persistent checks at latter. CLI opt-in and scratch candidates c784080 latest, follow-up runs must be checked. Keep prior frozen denominators, no main merge/release. Continue persistent state and full logical performance after this authorized gate.

### Third independent runner and CLI acceptance

[AMD EPYC 7763 run 46415569867](https://github.com/aquaori/AxiomScript/actions/runs/46415569867), code a08a7d0, passed 1,296,031 checks, five resident batch groups all 15/15 wins. Resident GM 22.854→36.897 (+14.044× V8); individual deltas +23.570, +17.232, +11.833, +3.814, +19.905. [G18 46415569532](https://github.com/aquaori/AxiomScript/actions/runs/46415569532) semantic and corpus passed, including actual CLI flag/manifest/negative option tests (898 aggregate, 6955 persistent checks). Latest scratch experiment c784080: [G18](https://github.com/aquaori/AxiomScript/actions/runs/46415744098), [paired benchmark](https://github.com/aquaori/AxiomScript/actions/runs/46415743820), [regular CI](https://github.com/aquaori/AxiomScript/actions/runs/46415743774), [frozen](https://github.com/aquaori/AxiomScript/actions/runs/46415743843), [Scene](https://github.com/aquaori/AxiomScript/actions/runs/46415744094) not all completed at this checkpoint. The validated LTO milestone is independent of this opt-in follow-up.

## User performance gate revision (2026-11-30)
Replace +0.3× with +100% relative improvement, independently in at least three modules/data structures/native TS capabilities. Prioritize the weakest paths (ordinary object interface, stateful class dispatch, closures); no counting multiple kernels of one capability as independent gates. Other Scene and semantic milestones unchanged. Baseline is best previously validated applicable path, with unchanged cost scope. c784080 scratch candidate and all named G18/Scene/frozen/regular regressions passed; scratch is included in baseline comparison, not retroactively counted as this round's improvement.

## G22 weak-path performance milestone (2026-11-30)

- [Detailed evidence and reproducible options](G22-Weak-Path-Performance-2026-11-30.md). The revised +100% gate is met by **three** independently measured below-V8 capabilities, all qualifying on native implementations: 12 closure recurrence cases 2.081–2.644x prior; original cellsForBounds dynamic array output 3.873–3.945x prior; original touchesEraser checked record-array input 2.482–2.740x prior on frozen cases, 2.329–2.666x on long paths. Compare strongest previous applicable ABI; no batch-resident substitution. Do not count matrix, DirtyRegionSet or bitwise as additional wins. Full Scene restoration and real-source coverage gates not met. Prior complete regression set f44e37c green, 5ab757e G18 passed, latest 32a9338 follow-up runs not all completed at documentation. Continue weakest stateful/record-input full logical workloads and real-source coverage. No main merge/release.


## G23 local Scene ABI and semantics (2026-11-30)

- [Implementation and evidence](G23-Scene-ABI-Semantics-2026-11-30.md). Graph numeric search/deletion, Math.imul, checked typed snapshots, scalar projections, call-scoped identity witnesses. Frozen census 19 -> 23/70 links, same 312 callable inventory. Four new original functions, 34110 passing differential assertions. Local regressions passed; remote CI not yet certified. No new stop gate: full restoration/throughput and independent real-source coverage not established, no comparable prior native performance baseline for new functions. Continue mutable closures, nested dynamic state and full logical operations. No main merge/release.

## G24: capture cells, nested collections and verified word representation (2026-11-30)

- [Implementation and evidence](G24-Scene-Closure-Word-2026-11-30.md). Native scalar mutable captures, local nested grids, early aggregate returns, inert module initialization, checked byte ABI and lossless integer loop representation. Scene census 24/70 linked, not restoration. Independent G4/G9 11/36, separate native-kernel real shard 1/3. Original checksum 2.766-3.064x V8 and 3.386-3.703x strongest pre-word byte implementation in two paired experiments including exact G23 archives; one qualifying capability, not three. Local regressions and corrected fixed-array coexistence pass; remote CI not certified. Continue ordinary object, persistent state and independent source coverage; no stop gate reached.

## G25: verified optional values, closed calls and independent coverage milestone (local 2026-12-01)

- [Implementation and evidence](G25-Verified-Optional-Callback-Graph-WASM-2026-12-01.md). General binary64 pow in CIR/Graph, verified borrowed induction, dense reduce, closed callback specialization, tagged optional scalars, expression evaluation order, dense iterator destructuring, optional numeric Map/Set, checked Graph WASM with explicit allocation/reuse, and bounded private persistent method calls.
- Frozen external source correctness 18/36 (13/24 primary, 5/12 holdout), up from G24 11/36 and latest in-turn 12/36. All original source hashes and oracle inputs preserved; 270 selected Native comparisons and 540 O0/O3 supplemental WASM comparisons. Independent shard 18/27 (17/24 authored, 1/3 real). User B=50% gate achieved; A and C not achieved. Weak full-interface record-array pairing yields only 1.00669x/1.023455x strongest previous, C still 1/3. No claim of complete Scene restoration, no main merge or release.

## G26/G29 correctness checkpoint (2026-12-01)

- Priority revised by user: restore the unchanged Aevia Scene Core/Engine business chain first, advance shared frozen-source coverage concurrently, defer standalone performance work. A/B/C remain alternatives, with no new stop gate. Pinned 245 SpatialGridIndex and 227 RenderOrderIndex operation traces are oracle-only until compiled original classes pass; see G26-Scene-Operation-Sequence-Oracle-2026-12-01.md.
- New persistent multi-vector ABI, checked graph-owned scalar/vector/grid/map state, stable slot+epoch rows and explicit suffix moves. Constructor source lowering admits fixed scalar parameters, literal/closed defaults and direct field initialization, rejects arbitrary constructor effects. Public scalar getters are emitted as real getters; independent state schema binds physical slots and signatures, linker cross-checks metadata. Constructor test 644 checks including O0/O3 Native/WASM, sanitizer and malformed HIR; no whole Scene claim.
- Last verified external frozen coverage 22/36 (17/24 primary, 5/12 holdout); two further candidates compile, pending full differential. G26 correctness workflow runs unchanged Native and zero-import WASM frozen cohorts, G26 tests and independent 27-case native-kernel shard on Actions. Reports are pending until workflow completion; no 26/36 claim. Prior performance experiments retained as opt-in evidence only, not extended or used to claim a new milestone.
- Both index implementations remain in isolated worker directories pending independent validation and integration. The branch checkpoint is not a milestone. No main merge or Release.

- G26: immutable call-region HIR and original nested Render IR equality (1,784 cases x four engines, generic 279 checks + sanitizer). See [G26-ReadOnly-Graph-2026-12-01.md](G26-ReadOnly-Graph-2026-12-01.md). Frozen checkpoint ff90dfe Actions 46484560972 verified 24/36 Native/WASM, all three jobs pass; no stopping milestone yet.

- G26: extend verified call-region graph to original diffRenderIR/applyRenderIRDelta (512 frames, 14,596 differential checks), direct local collection ownership, checked result identities and cyclic clone. 112 generic checks + ASan/UBSan/LSan. SceneCore/SceneEngine and index integration still pending; 24/36 confirmed.

- G26: original erasure interval functions 2,236 checks; closed generator 70 generic + 60 exact frozen prime comparisons, candidate 25/36. RenderOrder hardened main integration 920 original checks + 102 hardening + 4 forged-HIR rejects; 644 constructor checks preserved. Live iterator mutation semantics pending. No throughput work. See G26-ReadOnly-Graph-2026-12-01.md.

- G26: original cutIntervalsForStrokeAtom 97 cases x four engines, 1,572 checks and 20,220 exact callback calls; verified inline closure plus synchronous numeric-record callback ABI, 41 generic checks + ASan/UBSan/LSan. Entire erasure module now exercised at admitted input/callback boundary. Full Scene owner integration and next milestone pending.

- G26: original spatial owner integrated and tested 245/245 across Native/WASM O0/O3. Live render cursors pass 3,204 new checks plus the 920 frozen checks. Explicit region transfer, complete-reset proof, cursor lifetime and scoped callback hardening. Whole SceneEngine remains open.

- G26: linked readonly child owners across source modules in a single Native/WASM owner region, live typed collection cursors, checked scalar defaults, nullish and short-circuit semantics. 4,564 linked-child and 4,608 collection checks; original SpatialGridIndex and DirtyRegionSet exercised together in an explicit test parent, not SceneCore. Post-integration original spatial ASan/UBSan passes (LSan disabled for Node host). Original numeric-rest stroke projection helpers pass 5,202 checks across O0/O3. SceneCore constructor-callback child remains a blocker. No performance work or new stopping milestone.

## G26/G29 frozen typed owner integration (2026-12-01)

- Integrate the closed local-class/Float64Array certificate and independent ownership verifier for the unchanged d3-array fsum candidate. Native and zero-import WASM O0/O3 match 15 frozen cold/hot inputs (60 checks); existing primesUntil candidate retained. Full 36-case cohort and independent native-kernel shard required before claiming B=26/36. No denominator or workload changes.


## G26/G29 milestone B: 26/36 (2026-12-01)

[Detailed report](G26-Frozen26-Scene-Composition-2026-12-01.md), [archived evidence](evidence/g26-frozen26/checkpoint.json). The unchanged frozen external corpus reaches 26/36 (19/24 primary, 7/12 holdout) at 059a833, verified by Actions 46501927646 frozen job; Native and zero-import WASM O0/O3 new-candidate tests pass. Independent native-kernel shard 18/27, real 0/3. Graph job passed; Scene job lacked axs-compile and follow-up fixes CI build. Integrated graph child callback, lexical cursor, reset and ownership transfer; 7,132 four-target checks, native sanitizer 3,374; original Stroke functions 6,321 four-target checks with inout identities and malformed packet rejection. These are not whole Scene restoration. A remains unmeasured, C 1/3; only B is newly reached. Remaining target B=33/36; A requires matched full-interface Scene restoration/throughput pairs 50%/0.30x, 70%/0.42x, 90%/0.54x, 100%/0.60x; C requires three distinct weak capabilities each +100% relative to strongest comparable historical full ABI. No new gate, no standalone performance work, no main merge/release.


## G26/G29 B=26/36 delivery integration (2026-12-01)

[Final scope and report](G26-Frozen26-Scene-Composition-2026-12-01.md), [evidence checkpoint](evidence/g26-frozen26/checkpoint.json), code 3485e4e, [Actions 46509520692](https://github.com/aquaori/AxiomScript/actions/runs/46509520692). B=26/36 remains the sole accepted new milestone; user explicitly ended coverage expansion and independent performance work for this round. Repaired e73c2cf's readonly arity regression (279 generic + 7,136 original Render IR comparisons); missing axs-compile had already been addressed. Original SceneCore now constructs three real linked child owners and executes nine selected state methods: 4,486 four-target checks + 52 negatives, Native ASan/UBSan 2,092 + 36 negatives, separate static shadowing negatives. Nonempty typed collection/Map entry and spread regression 5,760; linked owners 4,564; Graph child 8,044 (3,830 native sanitizer); resident original Stroke child 4,634 (2,322 native sanitizer). No original-source changes; frozen WASM zero-import contract unchanged. The original SceneCore slice has empty operation/element state; the Graph/Stroke synthetic parents and standalone original functions are not a full SceneCore workload. Actual ingest/Render IR compilation attempt rejects nonlocal shared package import; SceneEngine rejects super constructor shape. Full nonempty orchestration, inheritance, virtual/canvas host capabilities and suspended generators remain open. No A/C gate, 33/36 expansion, performance or main merge/Release. Latest workflow status and log hashes are recorded in the evidence checkpoint.

Final remote acceptance: [Actions 46509520692](https://github.com/aquaori/AxiomScript/actions/runs/46509520692) on code 3485e4e completed successfully in all four jobs (frozen, native-kernel, graph, scene-readonly). Frozen retains the exact same 26/36 successful IDs, zero-import WASM 26/36; native-kernel remains 18/27 (external 0/3). The [Scene artifact](https://github.com/aquaori/AxiomScript/actions/runs/46509520692/artifacts/15422556800) confirms original SceneCore 4,488 checks + 54 negatives, Graph child 8,044 and Stroke resident child 4,634 across four targets; the two additional SceneCore checks/negatives are static proof cases, not restored business operations. Final reports/logs and artifact identifiers/digests are archived in the evidence checkpoint. This closes B=26/36 only.


## G26/G29 populated original Scene follow-up (2026-12-01)

[Detailed report](G26-Scene-Composition-Followup-2026-12-01.md), [evidence checkpoint](evidence/g26-scene-composition/checkpoint.json), code [222cb5d](https://github.com/aquaori/AxiomScript/commit/222cb5dc72c25c8c7ff76f1f041483c2d048652d). [Actions 46541114645](https://github.com/aquaori/AxiomScript/actions/runs/46541114645) all four jobs passed. B remains exactly 26/36 (19/24 primary, 7/12 holdout), same successful IDs, 780 zero-import WASM checks; independent native-kernel remains 18/27 (external 0/3). Original SceneEngine/SceneCore share one owner with actual Stroke, spatial and order children; checked project/re-export linking, closed inheritance and virtual dispatch, complete aggregate/scalar-preserving barrier, lexical generator visitor, checked Set and lexicographic query ordering. The real populated SceneEngine selected 17 methods passes 1,098 checks and 844 interface calls, plus 4 disposal negatives, across Native/WASM O0/O3 locally and in CI. Four targets each pass 12 nonempty reset cycles with exact initial allocation census restored; Native O0 ASan/UBSan 214 checks, 211 calls, LSan disabled. The unchanged upstream legacy ingest prefix plus supplemental state operations are not a full original Scene/V2 workload. A remains unachieved and its whole-scene functional percentage and matched full-ABI throughput are unmeasured: V2 static sticker asset state, delegated/suspended generators, recursive owners, retained text callbacks and Canvas remain blockers; other geometry queries not certified. No corpus or workload changes, independent throughput experiment, main merge or Release. Prior report sections describing empty state only are historical, superseded by this scoped integration.
