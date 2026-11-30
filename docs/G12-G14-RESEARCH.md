# G12–G14：纯原生计算内核与跨平台 SDK 研究（2026-11-30）

## 范围与实验纪律
基线 97fd6ba；本轮不引入 AI Harness，不新增 QuickJS 路径，不将 JS 解释/回退算作原生覆盖。G12–G14 为可运行的受限研究实现，G16/G17 方法在本轮用于验收，不代表完成整个后续研究阶段。固定 G4 99 项、G9 72 项以及 G12-G14 manifest 的 12 项定向程序。V8 为同机语义与性能基线；编译失败保留于分母；比值为 V8 耗时/AXS 耗时。跨 runner 性能不可直接归因于代码变化。

## 实现
- G12：Graph 后端扩展非递归内部引用辅助函数（包含循环，单终点返回，受限内联）；对象区域存活到函数出口；有引用循环内联时保守禁用部分回滚/复用/整数推断。不是通用跨函数引用 ABI。数字 Map 从链表实现替换为开放寻址哈希表（SameValueZero、扩容、tombstone、lazy fallback），支持 Set、has、delete、clear、size；局部非逃逸集合，尚不支持任意对象键、迭代、集合身份逃逸。有限可选数值字段通过 presence marker 实现读取、增删、in 和别名语义；固定上界 schema，不是任意动态形状。所有这些实现无追踪 GC，仍有原生分配和释放。
- G13：CIR 纯数值独立行批处理 alwaysinline/noalias（输入输出不重叠契约），独立 SoA ABI（C SDK、Node-API、WASM）；严格 FP，不启用 fast-math 或浮点归约重排。新增有限整数性固定点证明，保留有序范围检查，仅省略冗余整数往返检查。此优化与既有批处理收益分开。
- G14：sdk 命令、版本化 checked C ABI、错误码、header、静态/共享库、可选 WASM、SDK 元数据与 SHA256、value ABI 布局、owned buffer create/view/destroy 及 ctx 跨调用状态。调用方负责借用内存有效性及 handle 生命周期；未实现通用对象句柄、任意 TS 类 ABI、错误原子回滚。跨目标限 freestanding unchecked CIR，当前不支持跨目标动态 Graph/Map/owned buffer。
- G17：独立 Rust CIR 校验、Graph scope/kind/shape 审计、Rust 单测、ASan/UBSan、Lean Frontier/NativeSDK 模型级证明（索引、独立写、抽象 Map/tombstone）。Lean 不证明具体哈希探测实现或整个编译器语义等价；随机差分用于实际代码覆盖，不能替代证明。

## 命令
```sh
node src/axs.mjs sdk kernel.ts --out build/sdk --backend cir --opt 3 --wasm on
node src/axs.mjs sdk kernel.ts --out build/arm --triple aarch64-linux-gnu
node src/axs.mjs sdk kernel.ts --out build/android --triple aarch64-linux-android24
node src/axs.mjs sdk kernel.ts --out build/ios --triple arm64-apple-ios15.0
node src/axs.mjs sdk kernel.ts --out build/graph --backend graph --dynamic-maps on --reference-loops on --optional-records on
```
输出 axs_sdk.h、libaxs.a、宿主共享库（跨目标不输出共享库）、sdk.json，可选 axs.wasm。SoA 接口仅在纯数值独立行批处理可证时生成。--simd on 使用本机 march，不能与跨目标同时使用。

## 已完成实验（代码检查点与 CI 对应）
完整四 job 通过：46372443928（ea745e67，原生 hash）、46372710765（a4c4fe94，Set/摊销计时）、46373180818（1a92a8b0，optional/SoA）。平台专项 46373436803（501db48）：Linux x64 静态/共享、Windows x64 静态/DLL 通过；Linux AArch64 交叉静态归档并 QEMU 执行通过；Android ARM64、iOS ARM64、iOS simulator 仅对象/静态归档格式检查，未运行；macOS job cancelled。WASM 本机执行通过。G12_TEST 118 次含 sanitizer 差分，G14_TEST 累计126，12/12 定向正确、无追踪 GC，12/12 更快（46373436803 原生 job 141695350982，EPYC 7763）。短小样本 4096 次变输入聚合计时；避免早期单次计时的夸大比值。

| 定向族 | AXS/V8 范围（3 seeds） |
|---|---:|
| 引用辅助循环 | 3.038–3.087x |
| 动态 Map 循环 | 2.034–2.597x |
| 动态键偏移 Map（聚合） | 1.396–2.371x |
| 标量算术批处理（聚合） | 8.073–13.060x |

同一原生 job 三输入逐元素计算 SoA 对照（ms；数据驻留，单独测 AoS pack）：

| rows | V8 | AoS | SoA | pack+AoS | SoA/AoS |
|---:|---:|---:|---:|---:|---:|
|4096|0.012549|0.002815|0.002315|0.012949|1.216|
|65536|0.165543|0.048510|0.0413975|0.2000925|1.172|
|524288|1.354816|0.3969135|0.2963665|1.8416215|1.339|

早期纯一元批处理向量化消融（46372710765）相对旧批处理 1.007/.997/1.081x；原生对 V8 的整体优势不可全部归功于本轮向量化。

## 冻结覆盖率与真实源码
46373436803 jobs 141695350989 / 141695350966（日志已取得）：
| corpus | correct/total | faster | equal | slower | compile failed | geo on accepted |
|---|---:|---:|---:|---:|---:|---:|
| G4 |55/99|31|5|19|44|1.6153x|
| G9 |56/72|36|2|18|16|1.5043x|

生成项各54/60，真实外部 TS 共3/24、JS 0/12，Octane 0/15。合计111/171=64.91%，相对上一轮激进原生配置 55/99、56/72 无覆盖增量。外部源码3/36均慢于 V8；不能以定向新样本代替真实外部覆盖。性能组运行在不同型号 CPU，几何平均仅用于各组成功项的描述，不是全语料加速。

G16 方法：原始 Aevia eraseGeometry.ts，commit 8e2f00bab647c07805552da520f13e227a0a7707，blob faf751d662f9fd5960c532b8137fcac31237552d；touchesEraser + helper distanceToSegmentSquared，源码主体不改，类型 fixture 无运行时代码，合成输入；不是完整应用测试。46373436803 原生 job：
| rows | V8 ms | native batch ms | WASM resident ms |
|---:|---:|---:|---:|
|4096|0.344724|0.466423|0.544653|
|65536|5.762472|7.506813|8.878950|
|524288|45.175023|59.887209|70.823377|
结果精确，但真实热点尚未加速。

## 最新检查点
82816abe 新增整数性证明与 SDK owned buffer 跨调用状态；1290af1 新增原始 Aevia induction on/off 同机消融和固定四 seed 的随机 Map/Set 差分（288 次计划）以及 4 个 forged ID 拒绝。最新 run 46373941065 的 Lean proof 已通过；记录时 native 测试步骤已进入后续性能步骤，最新日志与全量复测尚未全部完成。不能将旧检查点的全部通过状态套用至最新代码。macOS 最新 job 也取消。后续附录以实际完成日志为准。

### 1290af1 最新原生专项验收（run 46373941065）
Native 141696966130、Lean 141696966535、Linux SDK 141696966558、Windows SDK 141696966461 均 success。Rust 23/23；G12_TEST 118/118（3 negative），G12_RANDOM 288/288（4 seeds、4 forged ID rejection）；G14_TEST 累计127（新增 owned-buffer 跨调用验证）。MacOS cancelled。定向 12/12 正确、12/12 无追踪 GC、12/12 胜出。四族比值依次为引用循环 2.580–2.639x、Map 1.931–2.077x、键偏移 1.494–2.005x、标量批处理 5.525–5.965x。
Aevia 同机归纳优化消融：

| rows | V8 ms | native ms | native induction off ms | WASM resident ms |
|---:|---:|---:|---:|---:|
|4096|0.152799|0.266496|0.293705|0.313138|
|65536|3.308132|4.271543|4.726959|5.135834|
|524288|25.849219|33.963208|37.608427|40.716869|

原生相对关闭归纳快 1.102–1.107x，但相对 V8 仅 0.573–0.774x。完整几何流程 240 atoms/312 intervals 精确一致，原始 V8 0.735645ms，native scalar FFI 8.231303ms，native traversal 2.509536ms（预打包 snapshot）。不夸大为整个 Aevia 应用加速。归纳开关还影响已有归纳优化，因此该消融衡量整组归纳相关优化，不单独隔离新增固定点规则。
