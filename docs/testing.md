# CacheLab 测试记录

- **测试日期**：2026-12-23
- **代码版本**：本目录当前文件（构建后的 index.html，97 KB 左右）
- **运行环境**：Windows；Python 3.12.14；Node v24.18.0；Chrome 159.0.8154.113（headless 及浏览器自动化）
- **原则**：下面只记录实际执行过的命令与观察到的结果；没有进行的测试也明确写出。

## 1. Python 参考模型测试

命令（cachelab 目录下）：

    python -m unittest discover -s tests -p "test_cache_ref.py" -v

实测结果：**Ran 16 tests — OK**（本次 0.24 s）。测试分为：

| 测试类 | 数量 | 核验内容 |
| --- | ---: | --- |
| LayoutTests | 4 | 默认布局、32 种合法几何、非法配置被拒绝、Tag/Index/Offset 提取与拼回（含 Index 0 位的全相联） |
| TraceParsingTests | 3 | 中英文分隔符、十进制与 0x 混用、空序列、超长、非法 token、越界 |
| GoldenTests | 8 | 手算期望：空间局部性、填满后 LRU 淘汰、同轨迹 FIFO 差异、LRU/FIFO 分岔、全相联、直接映射冲突、单次访问的字段/块范围、AMAT |
| InvariantTests | 1（内部 15,360 步） | 64 个合法配置 × 4 条轨迹：每一步的字段、命中/缺失、队列、快照、统计量 |

关键黄金期望（均来自事先手算，不是程序自己生成）：

| 配置 / 轨迹 | 期望 |
| --- | --- |
| 默认 64 B / 8 B / 2 路 LRU；轨迹 0x00,0x04,…,0x1C | 结果串 MHMHMHMH，4 命中 4 缺失 |
| 默认 LRU；轨迹「填满之后」12 步 | MMMMMMMMHHMH，3 命中 9 缺失，命中率 25.0%，AMAT 38.50 |
| 默认 FIFO；同一 12 步轨迹 | MMMMMMMMHHMM，2 命中 10 缺失，命中率 16.7%，AMAT 42.67 |
| 默认 LRU；0x00,0x20,0x00,0x40,0x00 | MMHMH，第 11 步的同类替换中淘汰 Tag 1，最后 0x00 命中 |
| 默认 FIFO；同一分岔轨迹 | MMHMM，第 4 步淘汰 Tag 0（不是 Tag 1），最后 0x00 缺失 |
| 32 B / 8 B / 4 路 / LRU；0x00,0x20,0x40,0x60,0x00 | MMMMH，单组全相联，Index 恒为 0，最后 LRU 顺序由 [0,1,2,3] 变 [1,2,3,0] |
| 32 B / 16 B / 1 路；0x00,0x20,0x00,0x20 | MMMM，直接映射同一路反复替换 |
| 默认配置；单次访问 0x2B | Tag=1、Index=1、Offset=3，块 0x28–0x2F；命中率 0.0%，AMAT 51.00 |

不变量测试对每个合法配置、每条轨迹的每一步都断言：

- Tag/Index/Offset 与地址一致；块起止地址正确；tag 在 tagBits 允许范围；
- 每个组满足：有效路数 ≤ 路数；order 恰好由全部有效路组成且不重复；组内 Tag 唯一；
- 命中：matchedWay == way，命中前该路 Tag 就是访问 Tag，不淘汰；LRU 命中后把该路移到队尾，FIFO 命中队列不变；
- 缺失：matchedWay 为空，目标组不含该 Tag；有空闲路时选编号最小的空闲路；组满时淘汰 order[0] 并正确报告 evictedTag/Way/块范围；
- 只有目标组改变，其他组的快照逐项相同；
- 累计 hits + misses = 已执行步数，最终 summary 的命中率、缺失率、AMAT 与公式一致。

## 2. Python → JavaScript 对拍

数据由参考模型确定性生成（固定种子 20261223）：

    python tests/generate_vectors.py

生成物 tests/vectors.json：**72 个模拟用例 + 11 个解析用例**。其中：

- 64 个用例覆盖全部 64 个合法参数组合（32 种几何 × 2 种替换策略），每个 48 步；四种轨迹模式轮换（随机、步长 8、0x20 冲突、步长 3）；
- 5 个内置预设 + 3 个额外黄金/分岔用例（FIFO 的「填满之后」、FIFO 的「LRU/FIFO 分岔」、全相联用例）。

命令：

    node --test tests/test_cache_core.mjs

实测结果：**tests 81 / pass 81 / fail 0**。每个向量用例都比较：

- 布局 layout 全字段（含位宽和各类计数）；
- 每一步的 18 个字段（地址、位域、hit、way、matchedWay、被淘汰项、块范围、命中前后的 order、累计 hits/misses）；
- 最终完整快照 setsAfter 与 Python 结果；
- summary 的 hits、misses、hitRate、missRate、amat（浮点误差 < 1e-9）。

此外测试了：非法配置被拒绝、模拟函数不修改输入、内置预设与核心一致、JSON 解析用例与 Python 一致、解析错误定位到具体项、AMAT 公式、空统计返回 null。

Node 测试从构建后的 index.html 中抽取 script#cache-core 执行，所以也间接验证了「源码 → 单文件」的构建结果与核心一致。

## 3. 浏览器端冒烟（实际交互）

在真实 Chromium（由 Chrome DevTools Protocol 驱动）中进行；关键结果：

| 场景 | 操作 | 实际观察 |
| --- | --- | --- |
| 首次加载 | 打开 index.html | 默认 64 B / 8 B / 2 路 / LRU；步骤 00 / 12；准备就绪；Cache 为冷启动全空 |
| 单步 | 点击「下一步」8 次 | 步骤 08 / 12；命中 0、缺失 8、命中率 0.0%、AMAT 51.00；第 8 步访问 0x38，Tag 001，Index 3，载入 W1 |
| LRU 淘汰 | 从步骤 8 再点 3 次到第 11 步 | 0x40：MISS · 缺失 · 替换；Index 0，Tag 010；按 LRU 淘汰 W1（Tag 001，0x20–0x27），在其上载入 0x40–0x47；命中 2、缺失 9、AMAT 41.91 |
| LRU 最后一步 | 跳到第 12 步 | 0x00：HIT · 命中 ✓；命中 3、缺失 9、命中率 25.0%、AMAT 38.50；W0 绿色高亮，队列 W1 → W0 |
| FIFO 切换 | 点 FIFO | 自动回到 00 / 12；之后跳到第 11 步可见淘汰 W0（Tag 000，0x00–0x07），而不是 LRU 的 W1 |
| FIFO 最后一步 | 跳到第 12 步 | 0x00：MISS · 缺失 · 替换；命中 2、缺失 10、命中率 16.7%、AMAT 42.67 |
| 重置 | 点击「重置」 | 回到 00 / 12，outcome 回到「准备就绪」，Cache 全空 |
| 自动播放 | 从步骤 0 点「自动」 | 按钮变「⏸ 暂停」；约 2.25 s 后到步骤 02 / 12；点暂停后 1.5 s 仍停在 02 / 12 |
| 播完重播 | 跳到 12 / 12 后点「↻ 重播」 | 回到 00 / 12 并自动开始；约 0.95 s 后到 01 / 12；点暂停可停住 |
| 键盘 ← → | 暂停在 01 / 12，按 →、← | 01 → 02 → 01；焦点在按钮上时也工作 |
| 参数自动降路 | 从 64 B / 8 B / 4 路改块大小为 32 B | 自动变 2 路；提示「这个容量与块大小放不下 4 路，已自动调整为 2 路组相联」；4 路按钮变 disabled；布局显示 Tag 3 位 + Index 0 位 + Offset 5 位；2 块 = 1 组 × 2 路；步骤归零 |
| 全相联 | 设 32 B / 8 B / 4 路，再跳第 5 步 | 只有 1 个 Set；布局为 Tag 5 位 + Offset 3 位，Index 0 位；底部说明「所有地址都在唯一的组」；第 5 步 0x20 淘汰 W0（Tag 00000），载入 Tag 00100；Index 图例隐藏 |
| 直接映射提示 | 从默认点「直接映射」 | 显示提示：直接映射每组只有 1 路，此时 LRU 与 FIFO 结果相同；位域变 Tag 2 / Index 3 / Offset 3 |
| 自定义非法序列 | 清空文本框输入 0x00, 0xZZ 并点应用 | 显示红色错误：第 2 项“0xZZ”无法识别：请使用十进制或 0x 开头的十六进制整数。仍显示上次已应用的 12 个地址，计数变「有未应用的修改」 |
| 自定义合法序列 | 输入 0x00, 0x04, 0x08, 0x0c, 0x10 并应用 | 00 / 05；计数 5 个地址；状态范围 0x00–0x10；无预设被高亮；下一步为 0x00 MISS 载入 W0（0x00–0x07） |
| Ctrl+Enter 快捷键 | 把文本框改为 0x00, 0x04, 0x08 并派发真实 Ctrl+Enter 键盘事件 | 计数由「有未应用的修改」变为「3 个地址」；步骤 00 / 03；范围 0x00–0x08；错误隐藏；无需点击按钮即应用成功 |
| 历史行键盘跳转 | 聚焦历史表第 7 行并按 Enter | 步骤变为 07 / 12，outcome 为 MISS · 缺失 · 载入；重绘后焦点仍在新的第 7 行（activeElement 为 TR，data-step=7），当前行高亮 |
| 历史行 / 步骤条跳转 | 点历史表第 11 行、步骤条第 12 格 | 两者都把步骤切到对应值并重绘当前访问与 Cache 状态 |
| 缺失代价输入 | 在 LRU 第 12 步把缺失代价从 50 改为 100，再改回 50 | 命中/缺失与命中率不变（3 / 9 / 25.0%）；AMAT 由 38.50 → 76.00 → 38.50，符合 1 + 缺失率 × 缺失代价 |
| 控制台 | 刷新并操作后查看 console | 0 条错误/警告；页面无任何网络请求（file:// 离线加载） |

## 4. 布局与响应式检查

用 Chrome DevTools Protocol 设置设备指标并实际截图/测量：

| 视口 | 检查 | 结果 |
| --- | --- | --- |
| 1440 × 1100 | 页面截图与滚动 | 首屏、工作台、Cache 状态与指标卡片排版正常；无页面级横向滚动；完整页高约 2300 px |
| 1280 × 800 | 浏览器工具实际点击 | 所有上述交互均在此视口下完成 |
| 390 × 844（mobile=true） | 读取 innerWidth、scrollWidth 与所有元素边界 | innerWidth=390；documentElement.scrollWidth=390；clientWidth=390；h1 计算字号 36.66px；页面没有横向溢出。唯一超出视口的是 .history-table（min-width 830），它被限制在 .table-wrap 内部横向滚动，属预期 |
| 1440 → 390 重新加载 | 截图 | 标题、标签、参数分组、历史表格均按断点堆叠；见 04-mobile-390.png |

补充：390 px 检查发现初版标题/网格某列会撑宽页面；已通过给 .hero__copy 加 min-width: 0、给标题加 overflow-wrap: anywhere、在窄屏把 h1 字号改为 clamp(30px, 9.4vw, 44px) 修复，再复测 scrollWidth 为 390。

## 5. 没有做 / 不能声称的验证

- 没有在 Firefox、Safari 或真实手机上逐一运行（交互和 390 px 版式只在 Chrome / Chromium 验证）；
- 没有做真实硬件性能测量；页面上的 AMAT 是公式估算，不应当当作实测加速比；
- 没有做屏幕阅读器全流程测试（只检查了按钮 role/aria-checked/aria-label 与快照）；
- 浏览器交互检查使用外部浏览器工具与临时 CDP 脚本，不是随仓库提供的浏览器自动化测试；仓库内可重跑的是第 1、2 节命令与第 3 节的清单。

## 6. 复核清单（可重跑）

1. 浏览器打开 index.html，确认默认 64 B / 8 B / 2 路 / LRU。
2. 连点下一步到第 11 步：应看到 0x40 MISS、LRU 淘汰 W1/Tag001/0x20–0x27；第 12 步命中，3 命中 / 9 缺失 / 25.0% / 38.50。
3. 切 FIFO（步骤归零），跳到第 12 步：2 命中 / 10 缺失 / 16.7% / 42.67；第 11 步淘汰 W0/Tag000。
4. 切到 32 B / 8 B / 4 路：应只剩 1 个 Set，Index 0 位；第 5 步 0x20 替换 W0。
5. 输入 0x00, 0xZZ→应用：应出现定位到第 2 项的错误；输入合法 5 个地址→应用：00 / 05。
6. 在 cachelab 目录执行 README 中的 Python 与 Node 测试命令，确认 16 项 / 81 项全部通过。

## 7. 截图

- [01-overview.png](screenshots/01-overview.png)：1440 × 1100 首屏
- [02-lru-eviction-step11.png](screenshots/02-lru-eviction-step11.png)：LRU 第 11 步，淘汰 W1 并载入 0x40
- [03-fifo-step12.png](screenshots/03-fifo-step12.png)：FIFO 第 12 步，与 LRU 的分岔结果
- [04-mobile-390.png](screenshots/04-mobile-390.png)：390 × 844 移动视口首屏
