# CacheLab

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**CacheLab** 是一个零依赖、可离线运行的 Cache 地址映射与替换策略交互实验工具。打开一个 HTML 文件，就能逐步观察 8 位字节地址如何被拆成 Tag / Index / Offset，Cache 如何命中、载入与替换，以及 LRU 和 FIFO 在同一条访问序列上的差别。

![CacheLab 界面预览](docs/screenshots/01-overview.png)

## 特性

- **纯浏览器运行**：单个 `index.html` 内联全部 CSS 与 JavaScript，无需服务器、联网、Node 或任何框架。
- **可调参数**：Cache 容量 32 / 64 / 128 B，块大小 4 / 8 / 16 / 32 B；支持**直接映射、全相联映射与组相联映射**，组相联下可选 2 / 4 / 8 / 16 路（按当前块数动态可用）；LRU / FIFO。
- **地址位域可视化**：实时推导 Tag / Index / Offset 位宽，并把当前地址展开成三位域。
- **逐步执行**：单步、上一步、重置、自动播放、重播；点击步骤条或历史行直接跳转；← / → 键也可单步。
- **过程解释**：显示命中或缺失原因、载入与淘汰的块及其地址范围、每组每路状态与替换队列。
- **指标**：已执行步数、累计命中 / 缺失、命中率、AMAT 估算（缺失代价可调）。
- **内置示例**：5 条典型访问序列；也支持最多 64 个地址的自定义序列。
- **可验证**：纯函数核心 + 独立的 Python 标准库参考模型 + 自动生成的跨语言测试向量。

## 快速开始

运行时不需要安装或构建，直接用现代浏览器打开 `index.html`：

```bash
git clone https://github.com/Takagi-Masao/cachelab.git
cd cachelab
# 然后用浏览器打开 index.html
```

也可以起一个本地静态服务器：

```bash
python -m http.server 8000
# 访问 http://localhost:8000/
```

默认配置为 **64 B 容量 / 8 B 块 / 组相联映射（2 路）/ LRU / 8 位地址**，默认加载示例「填满之后」（12 次访问）。

## 使用

| 想做什么 | 操作 |
| --- | --- |
| 修改 Cache 结构 | 在「实验参数」中选择容量、块大小、映射方式、组相联路数或替换策略；改动后会自动重算并回到起点。 |
| 加载或输入序列 | 点击内置示例，或在文本框输入后用「应用并重置」；也可以在文本框内按 Ctrl+Enter。 |
| 逐步观察 | 点击「下一步 / 上一步」，或点击步骤条、历史表中的行；键盘 ← / → 也可单步。 |
| 自动播放 | 点击「自动」开始；可暂停；播放结束后按钮变为「重播」。 |
| 改变 AMAT 假设 | 调整「缺失代价」（1–500 周期）。它只影响 AMAT 估算，不影响命中 / 缺失。 |
| 查看模型边界 | 展开页面底部的「模型口径与边界」。 |

### 参数范围与自动修正

| 参数 | 默认 | 可选值 |
| --- | --- | --- |
| `capacityBytes` | `64` | `32`、`64`、`128` B |
| `blockSize` | `8` | `4`、`8`、`16`、`32` B |
| 映射方式 | 组相联映射 | 直接映射、全相联映射、组相联映射 |
| 组相联路数（仅组相联时可选） | `2` 路 | `2`、`4`、`8`、`16` 路中当前块数允许的值 |
| `replacement` | `lru` | `lru`、`fifo` |
| 地址位宽 | `8` bit | 固定 |
| 核心参数 `associativity` | `2` | 1 = 直接映射；`blockCount` = 全相联；2 / 4 / 8 / 16 = 组相联的每组路数 |

三种映射方式由 `associativity` 唯一表示：直接映射为 1 路，全相联映射为 `blockCount` 路（只有 1 组，Index 0 位），组相联映射为介于两者之间的 2 的幂。组相联路数只列出满足 `2 ≤ ways < blockCount` 的选项（总块数不足 4 时无法组成多路组相联，映射方式按钮会自动禁用）。切换容量或块大小后，若当前组相联路数不再可用，会自动降为可用的最大路数并提示；若完全没有可用的组相联路数，则回退为直接映射并提示。

按 `associativity` 去重后共有 **42 种合法的映射/路数组合**；乘以 LRU / FIFO 后共 **84 种合法配置**。

## 模型约定

地址字段从高位到低位依次为 Tag、Index、Offset；Offset 占最低位。布局参数由以下公式推导：

```text
blockCount = capacityBytes / blockSize
setCount   = blockCount / associativity
offsetBits = log2(blockSize)
indexBits  = log2(setCount)
tagBits    = addressBits - offsetBits - indexBits
address    = | Tag (tagBits) | Index (indexBits) | Offset (offsetBits) |
```

- 每次访问是一个字节的**只读**访问。Offset 只负责选择块内字节，**不参与 Tag 比较**，不影响命中。
- Cache 初始全部为空（冷启动）；访问粒度是字节，缺失时按整个块载入。
- **映射方式**：`associativity = 1` 为直接映射（每组 1 路）；`associativity = blockCount` 为全相联映射（只有 1 组，Index 0 位）；组相联映射的 `associativity` 为每组路数（2、4、8、16 等 2 的幂，且 `2 ≤ ways < blockCount`，至少 2 组）。
- **命中**：LRU 把该路移到最近使用端；FIFO 命中不改变进入顺序。命中不发生替换。
- **缺失且组内有空闲路**：选编号最小的空闲路（`W0` 优先），不淘汰旧块。
- **缺失且组已满**：淘汰替换队列的首部。LRU 队首是最久未使用的一路，FIFO 队首是最早进入的一路；新块放入被淘汰的同一路，并进入队列「新」端。
- 队列统一按 **旧 → 新** 显示，因此队首就是下一个被淘汰的块。
- **AMAT** = 命中时间 + 缺失率 × 缺失代价。本工具假设命中时间为 1 周期，缺失代价默认 50 周期（可调 1–500）。该值是教学估算，不是实测性能。
- **访问序列格式**：十进制或 `0x` 开头的十六进制；可用逗号、空格、换行、分号（包括中文逗号、分号、顿号）分隔；最多 64 项；每项必须在 `0–255` 范围内。非法输入会定位到具体项。

### 一次可复现的 LRU / FIFO 对照

默认参数（64 B / 8 B / 2 路）下，加载「填满之后」：

```text
0x00, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0x00, 0x08, 0x40, 0x00
```

| 策略 | 结果串（`H` 命中 / `M` 缺失） | 命中 | 缺失 | 命中率 | AMAT（缺失代价 50） |
| --- | --- | ---: | ---: | ---: | ---: |
| LRU | `MMMMMMMMHHMH` | 3 | 9 | 25.0% | 38.50 |
| FIFO | `MMMMMMMMHHMM` | 2 | 10 | 16.7% | 42.67 |

第 11 步访问 `0x40`（Index = 0，Tag = 010）时组已满：LRU 淘汰 W1 中 Tag = 001 的 `0x20–0x27` 块；FIFO 淘汰 W0 中 Tag = 000 的 `0x00–0x07` 块。于是第 12 步访问 `0x00` 时，LRU 命中 W0，而 FIFO 再次缺失。

### 内置示例

| 示例 | 访问序列 | 观察点（默认参数下） |
| --- | --- | --- |
| 空间局部性 | `0x00, 0x04, 0x08, 0x0C, 0x10, 0x14, 0x18, 0x1C` | 相邻字节共享一个块：Offset 在变，Tag 和 Index 不变。 |
| 循环复用 | `0x00, 0x08, 0x10, 0x18` × 3 | 第一轮冷启动之后，后两轮依靠时间局部性命中。 |
| 填满之后 | 见上一节 | 先填满 8 个块，再引入新块，观察组满时淘汰哪个旧块。 |
| 步长冲突 | `0x00, 0x20, 0x40, 0x60` × 2 | 四个块争用同一组：试试切换成全相联映射或调整组相联路数。 |
| LRU / FIFO 分岔 | `0x00, 0x20, 0x00, 0x40, 0x00` | 切换替换策略，对照最后的访问结果。 |

## 设计

```text
                    ┌──────────────────────── index.html ────────────────────────┐
                    │  HTML + CSS                                                │
                    │  ├─ cache-core.js   纯函数：布局、解析、模拟、指标          │
                    │  └─ cache-ui.js     状态、渲染、键盘与鼠标交互              │
                    └────────────────────────────────────────────────────────────┘
                              ▲                              ▲
                              │ 对拍                         │ 内联
                              │                              │
              reference/cache_ref.py ──▶ tests/vectors.json  tools/build.py
              （独立的 Python 标准库参考模型）   │           （把 src 合成单文件）
                                                      ▼
                                          tests/test_cache_core.mjs
```

- `src/cache-core.js`：无 DOM 依赖的纯逻辑核心。输入配置和地址数组，输出布局、每一步记录、快照与汇总统计。Node 测试直接从构建后的 `index.html` 中抽取这段脚本执行。
- `src/cache-ui.js`：保存当前配置、已应用序列、仿真结果和当前步骤；根据核心的每一步记录渲染位域、解释文字、Set 卡片、指标与历史表。
- `reference/cache_ref.py`：同规格的独立 Python 实现，不参与网页运行；用于手算核对、生成测试向量。
- `tools/build.py`：仅用标准库把 `src` 中的模板、核心和 UI 内联为单个 `index.html`。

关键数据结构：

- 每个 Set 的 `ways` 是长度等于每组路数（`associativity`）的数组，元素为 Tag 或 `null`；
- `order` 是有效路号数组，统一按「旧 → 新」排列：LRU 下是最近使用顺序，FIFO 下是进入顺序；组满时取 `order[0]` 淘汰；
- 每一步保存 `tag / index / offset`、`hit`、`way`、`evictedTag`、`orderBefore / orderAfter`、`setsAfter` 与累计计数；UI 的所有状态都从这些记录派生。

### 项目结构

```text
.
├── .gitattributes                统一使用 LF 换行
├── .gitignore
├── .markdownlint.json            Markdown lint 配置（关闭行长限制）
├── LICENSE                       MIT
├── README.md
├── index.html                    最终运行文件（由 src 构建，全部内联）
├── src/
│   ├── cache-core.js             纯逻辑核心（可在浏览器 / Node 中运行）
│   ├── cache-ui.js               UI 层：状态、渲染、交互
│   └── index.template.html       HTML 结构 + CSS + 内联占位符
├── reference/
│   └── cache_ref.py              独立的 Python 标准库参考模型
├── tests/
│   ├── test_cache_ref.py         unittest：黄金用例、解析、不变量
│   ├── generate_vectors.py       从参考模型生成 vectors.json
│   ├── vectors.json              92 个模拟向量 + 11 个解析用例（生成物）
│   └── test_cache_core.mjs       Node 内置 test：Python ↔ JS 逐步对拍
├── tools/
│   └── build.py                  把 src 内联为单个 index.html
└── docs/
    ├── testing.md                实测记录与复核清单
    └── screenshots/              界面与结果截图
```

## 构建与测试

运行时不需要构建；以下命令用于修改源码后的验证。需要 Python 3.9+ 与 Node 18+（本次在 Python 3.12.14、Node 24.18.0 上验证），不需要安装任何第三方包。

```bash
# 把 src 中的模板、核心和 UI 重新内联为 index.html
python tools/build.py

# Python 参考模型：布局与解析、黄金用例、不变量
python -m unittest discover -s tests -p "test_cache_ref.py" -v

# 只在修改了参考模型时需要：重新生成对拍向量
python tests/generate_vectors.py

# JS 核心与 Python 参考模型逐步对拍
node --test tests/test_cache_core.mjs
```

当前测试结果：

- **Python**：16 个 unittest 通过。覆盖布局 / 解析 / 黄金用例，以及 84 个合法配置 × 4 条轨迹、共 20,160 个访问步骤的不变量检查。
- **Node**：103 个测试通过，其中 92 个是从 `tests/vectors.json` 读取的逐步对拍用例（每一步 18 个字段与最终快照），其余覆盖解析、配置校验、组相联路数候选、指标公式、纯函数性和预设一致性。
- **浏览器**：在 Chrome 159 的 1440、1280、390 px 视口下验证交互；390 × 844 移动模拟下 `document.documentElement.scrollWidth === innerWidth === 390`，无页面级横向滚动。
- 更详细的检查项、局限与复核步骤见 `docs/testing.md`。

## 范围与后续方向

当前原型有意保持小而可验证：

- 已实现：单级数据 Cache、只读访问、8 位字节地址、冷启动、直接映射 / 全相联映射 / 组相联映射（2、4、8、16 路）、LRU / FIFO、逐访问可视化、命中率与 AMAT 估算。
- 不支持：写入访问、写回 / 写分配、脏位、多级 Cache、指令 Cache、一致性与预取、真实硬件时序 / 性能测量、任意地址位宽、超过 64 步的长轨迹。

后续可扩展方向：写入与写策略、多级 Cache、更多替换策略（如 PLRU）、可变地址宽度、CSV 导出、练习 / 预测模式。

## 贡献

欢迎通过 Issue 或 Pull Request 提交问题与改进。修改核心逻辑时，请：

1. 同步更新 `reference/cache_ref.py` 与 `src/cache-core.js`；
2. 运行 `python tests/generate_vectors.py` 重新生成向量；
3. 执行 `python tools/build.py` 并确保上面的全部测试通过。

## 许可证

本项目采用 [MIT License](LICENSE)。
