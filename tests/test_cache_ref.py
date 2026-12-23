"""CacheLab 参考模型的黄金用例、解析测试与性质测试（仅标准库）。

运行：在 cachelab 目录执行
    python -m unittest discover -s tests -p "test_cache_ref.py" -v
网页 JS 核心的对拍见 tests/test_cache_core.mjs。
"""

from __future__ import annotations

import random
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from reference.cache_ref import (  # noqa: E402
    MAX_TRACE_ACCESSES,
    CacheSpecError,
    TraceParseError,
    default_config,
    derive_layout,
    extract_fields,
    metrics,
    parse_trace,
    simulate,
)


CAPACITIES = (32, 64, 128)
BLOCK_SIZES = (4, 8, 16, 32)
# 1 路=直接映射；总块数路=全相联；中间的 2 的幂=组相联（2/4/8/16 路）。
ASSOCIATIVITIES = (1, 2, 4, 8, 16, 32)
REPLACEMENTS = ("lru", "fifo")
DEFAULT_TRACE = [0x00, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0x00, 0x08, 0x40, 0x00]


def pattern(result):
    return "".join("H" if step["hit"] else "M" for step in result["steps"])


class LayoutTests(unittest.TestCase):
    def test_default_layout(self):
        layout = derive_layout(default_config())
        self.assertEqual(
            {k: layout[k] for k in ("blockCount", "setCount", "offsetBits", "indexBits", "tagBits")},
            {"blockCount": 8, "setCount": 4, "offsetBits": 3, "indexBits": 2, "tagBits": 3},
        )
        self.assertEqual(layout["offsetBits"] + layout["indexBits"] + layout["tagBits"], 8)
        self.assertEqual(layout["setCount"] * layout["associativity"], layout["blockCount"])
        self.assertEqual(layout["blockCount"] * layout["blockSize"], layout["capacityBytes"])

    def test_valid_ui_combinations(self):
        valid = []
        for capacity in CAPACITIES:
            for block_size in BLOCK_SIZES:
                for ways in ASSOCIATIVITIES:
                    config = {
                        "addressBits": 8,
                        "capacityBytes": capacity,
                        "blockSize": block_size,
                        "associativity": ways,
                        "replacement": "lru",
                    }
                    try:
                        layout = derive_layout(config)
                    except CacheSpecError:
                        continue
                    valid.append((capacity, block_size, ways))
                    self.assertGreaterEqual(layout["tagBits"], 1)
                    self.assertEqual(
                        layout["tagBits"] + layout["indexBits"] + layout["offsetBits"], 8
                    )
                    self.assertEqual(1 << layout["offsetBits"], block_size)
                    self.assertEqual(1 << layout["indexBits"], layout["setCount"])
                    self.assertEqual(layout["blockCount"] * block_size, capacity)
                    self.assertEqual(layout["setCount"] * ways, layout["blockCount"])
        # 3 容量 × 4 块大小 × 6 种路数中，合法的共有 42 种（含直接、全相联、2/4/8/16 路组相联）。
        self.assertEqual(len(valid), 42)

    def test_invalid_configs_raise(self):
        base = default_config()
        bad_cases = [
            {"associativity": 4, "capacityBytes": 32, "blockSize": 16},  # 只有 2 块
            {"capacityBytes": 48},  # 非 2 的幂
            {"blockSize": 6},
            {"associativity": 3},
            {"replacement": "clock"},
            {"addressBits": 5},  # 3+2+3=8 > 5，Tag 位宽不足或溢出
        ]
        for change in bad_cases:
            config = dict(base, **change)
            with self.subTest(change=change):
                with self.assertRaises(CacheSpecError):
                    derive_layout(config)

    def test_extract_fields(self):
        layout = derive_layout(default_config())
        self.assertEqual(extract_fields(layout, 0x00), {"tag": 0, "index": 0, "offset": 0})
        self.assertEqual(extract_fields(layout, 0x2B), {"tag": 1, "index": 1, "offset": 3})
        self.assertEqual(extract_fields(layout, 0xFF), {"tag": 7, "index": 3, "offset": 7})
        # Tag = 1 (001), Index = 1 (01), Offset = 3 (011) 拼回 0x2B。
        fields = extract_fields(layout, 0x2B)
        rebuilt = (fields["tag"] << (layout["indexBits"] + layout["offsetBits"])) | (
            fields["index"] << layout["offsetBits"]
        ) | fields["offset"]
        self.assertEqual(rebuilt, 0x2B)
        # Index 为 0 位时，所有地址都进入唯一的组。
        full_assoc = derive_layout({
            "addressBits": 8, "capacityBytes": 32, "blockSize": 8, "associativity": 4,
            "replacement": "lru",
        })
        self.assertEqual(full_assoc["indexBits"], 0)
        self.assertEqual(full_assoc["setCount"], 1)
        self.assertEqual(full_assoc["tagBits"], 5)
        self.assertEqual(extract_fields(full_assoc, 0x60), {"tag": 12, "index": 0, "offset": 0})
        with self.assertRaises(ValueError):
            extract_fields(layout, 256)


class TraceParsingTests(unittest.TestCase):
    def test_mixed_separators_and_bases(self):
        text = "0x00，0x08；16\n24、0X0A, 010;255"
        self.assertEqual(parse_trace(text), [0, 8, 16, 24, 10, 10, 255])
        self.assertEqual(parse_trace("1 2\t3\r\n4"), [1, 2, 3, 4])

    def test_limit_and_empty(self):
        self.assertEqual(len(parse_trace(" ".join(["0"] * MAX_TRACE_ACCESSES))), MAX_TRACE_ACCESSES)
        with self.assertRaises(TraceParseError):
            parse_trace(" ".join(["0"] * (MAX_TRACE_ACCESSES + 1)))
        for text in ("", "   ", "，；\n", " , , "):
            with self.assertRaises(TraceParseError):
                parse_trace(text)

    def test_invalid_tokens_and_range(self):
        for text in ("ff", "0x1G", "-1", "1.5", "0x", "abc", "1 2 x", "0x100", "256", "99999999999999999999"):
            with self.subTest(text=text):
                with self.assertRaises(TraceParseError):
                    parse_trace(text)
        # 同一个十进制串在有符号数语境里也不能被当成负数。
        self.assertEqual(parse_trace("255")[0], 255)


class GoldenTests(unittest.TestCase):
    def test_spatial_locality_pattern(self):
        result = simulate(default_config(), [0x00, 0x04, 0x08, 0x0C, 0x10, 0x14, 0x18, 0x1C])
        self.assertEqual(pattern(result), "MHMHMHMH")
        for step in result["steps"]:
            # 0x00/0x04 等在同一块内，offset 不同但 Tag/Index 相同。
            if step["step"] in (1, 2):
                self.assertEqual((step["tag"], step["index"]), (0, 0))
                self.assertEqual(step["offset"], 0 if step["step"] == 1 else 4)
            if step["step"] == 2:
                self.assertTrue(step["hit"])
                self.assertEqual(step["matchedWay"], 0)
        self.assertEqual((result["summary"]["hits"], result["summary"]["misses"]), (4, 4))

    def test_default_fill_then_lru_eviction(self):
        result = simulate(default_config(), DEFAULT_TRACE)
        self.assertEqual(pattern(result), "MMMMMMMMHHMH")
        step = result["steps"][10]  # 第 11 次访问：0x40
        self.assertEqual(step["address"], 0x40)
        self.assertFalse(step["hit"])
        self.assertEqual((step["tag"], step["index"], step["offset"]), (2, 0, 0))
        self.assertEqual((step["way"], step["evictedWay"], step["evictedTag"]), (1, 1, 1))
        self.assertEqual((step["evictedStart"], step["evictedEnd"]), (0x20, 0x27))
        self.assertEqual(step["orderBefore"], [1, 0])  # W1 是更久未使用的一端
        self.assertEqual(step["orderAfter"], [0, 1])
        self.assertEqual(step["setsAfter"][0]["ways"], [0, 2])
        self.assertEqual((result["summary"]["hits"], result["summary"]["misses"]), (3, 9))
        self.assertEqual(result["summary"]["hitRate"], 0.25)
        self.assertEqual(result["summary"]["missRate"], 0.75)
        self.assertEqual(result["summary"]["amat"], 38.5)  # 1 + 0.75 × 50
        # 最后一步 0x00 命中 W0，LRU 把它移到最新端。
        last = result["steps"][-1]
        self.assertTrue(last["hit"])
        self.assertEqual((last["way"], last["matchedWay"]), (0, 0))
        self.assertEqual(last["orderBefore"], [0, 1])
        self.assertEqual(last["orderAfter"], [1, 0])
        self.assertEqual(last["setsAfter"][0], {"ways": [0, 2], "order": [1, 0]})

    def test_fifo_differs_on_same_trace(self):
        lru = simulate(default_config(), DEFAULT_TRACE)
        fifo = simulate(dict(default_config(), replacement="fifo"), DEFAULT_TRACE)
        self.assertEqual(pattern(lru), "MMMMMMMMHHMH")
        self.assertEqual(pattern(fifo), "MMMMMMMMHHMM")
        self.assertEqual((fifo["summary"]["hits"], fifo["summary"]["misses"]), (2, 10))
        # FIFO：第 11 步淘汰最先进入的 W0（tag 0）；第 12 步又淘汰 W1（tag 1）。
        s11, s12 = fifo["steps"][10], fifo["steps"][11]
        self.assertEqual((s11["way"], s11["evictedWay"], s11["evictedTag"]), (0, 0, 0))
        self.assertEqual((s12["way"], s12["evictedWay"], s12["evictedTag"]), (1, 1, 1))
        self.assertEqual(fifo["steps"][-1]["setsAfter"][0], {"ways": [2, 0], "order": [0, 1]})
        # 第 9 步（0x00）命中时，FIFO 的队列不刷新。
        self.assertEqual(fifo["steps"][8]["orderBefore"], [0, 1])
        self.assertEqual(fifo["steps"][8]["orderAfter"], [0, 1])
        self.assertEqual(lru["steps"][8]["orderBefore"], [0, 1])
        self.assertEqual(lru["steps"][8]["orderAfter"], [1, 0])

    def test_lru_fifo_fork(self):
        trace = [0x00, 0x20, 0x00, 0x40, 0x00]
        lru = simulate(default_config(), trace)
        fifo = simulate(dict(default_config(), replacement="fifo"), trace)
        self.assertEqual(pattern(lru), "MMHMH")
        self.assertEqual(pattern(fifo), "MMHMM")
        self.assertEqual((lru["summary"]["hits"], lru["summary"]["misses"]), (2, 3))
        self.assertEqual((fifo["summary"]["hits"], fifo["summary"]["misses"]), (1, 4))
        self.assertEqual(lru["steps"][-1]["setsAfter"][0], {"ways": [0, 2], "order": [1, 0]})
        self.assertEqual(fifo["steps"][-1]["setsAfter"][0], {"ways": [2, 0], "order": [0, 1]})
        self.assertEqual(lru["steps"][3]["evictedTag"], 1)  # LRU 淘汰 0x20
        self.assertEqual(fifo["steps"][3]["evictedTag"], 0)  # FIFO 淘汰 0x00

    def test_fully_associative_single_set(self):
        config = {
            "addressBits": 8, "capacityBytes": 32, "blockSize": 8, "associativity": 4,
            "replacement": "lru",
        }
        result = simulate(config, [0x00, 0x20, 0x40, 0x60, 0x00])
        self.assertEqual(result["layout"]["indexBits"], 0)
        self.assertEqual(result["layout"]["setCount"], 1)
        self.assertEqual(len(result["initialSets"]), 1)
        self.assertEqual(pattern(result), "MMMMH")
        self.assertTrue(all(step["index"] == 0 for step in result["steps"]))
        self.assertEqual([step["way"] for step in result["steps"][:4]], [0, 1, 2, 3])
        last = result["steps"][-1]
        self.assertEqual((last["orderBefore"], last["orderAfter"]), ([0, 1, 2, 3], [1, 2, 3, 0]))
        self.assertTrue(all(step["evictedTag"] is None for step in result["steps"]))

    def test_direct_mapped_conflict(self):
        config = {
            "addressBits": 8, "capacityBytes": 32, "blockSize": 16, "associativity": 1,
            "replacement": "lru",
        }
        result = simulate(config, [0x00, 0x20, 0x00, 0x20])
        self.assertEqual((result["layout"]["setCount"], result["layout"]["indexBits"]), (2, 1))
        self.assertEqual(pattern(result), "MMMM")
        self.assertEqual([s["evictedTag"] for s in result["steps"]], [None, 0, 1, 0])
        self.assertTrue(all(s["index"] == 0 and s["way"] == 0 for s in result["steps"]))

    def test_single_access_fields_and_block_range(self):
        result = simulate(default_config(), [0x2B])
        step = result["steps"][0]
        self.assertEqual((step["tag"], step["index"], step["offset"]), (1, 1, 3))
        self.assertEqual((step["blockStart"], step["blockEnd"]), (0x28, 0x2F))
        self.assertEqual(step["matchedWay"], None)
        self.assertEqual((step["hits"], step["misses"]), (0, 1))
        self.assertEqual(result["summary"]["hitRate"], 0.0)
        self.assertEqual(result["summary"]["amat"], 51.0)  # 1 + 1 × 50

    def test_metrics_formula(self):
        m = metrics(4, 3, 1, 1, 50)
        self.assertEqual((m["hitRate"], m["missRate"], m["amat"]), (0.75, 0.25, 13.5))
        empty = metrics(0, 0, 0)
        self.assertIsNone(empty["hitRate"])
        self.assertIsNone(empty["missRate"])
        self.assertIsNone(empty["amat"])
        # 缺失代价是可变假设，不改变命中/缺失本身。
        self.assertEqual(metrics(4, 3, 1, 1, 100)["amat"], 26.0)
        with self.assertRaises(ValueError):
            metrics(4, 2, 1)


class InvariantTests(unittest.TestCase):
    def _assert_sets_valid(self, layout, sets):
        ways_count = layout["associativity"]
        max_tag = (1 << layout["tagBits"]) - 1
        self.assertEqual(len(sets), layout["setCount"])
        for cache_set in sets:
            self.assertEqual(len(cache_set["ways"]), ways_count)
            valid_ways = [w for w, tag in enumerate(cache_set["ways"]) if tag is not None]
            self.assertLessEqual(len(valid_ways), ways_count)
            self.assertEqual(sorted(cache_set["order"]), valid_ways)
            self.assertEqual(len(cache_set["order"]), len(set(cache_set["order"])))
            tags = [tag for tag in cache_set["ways"] if tag is not None]
            self.assertEqual(len(tags), len(set(tags)), "同一组内不应出现重复 Tag")
            for tag in tags:
                self.assertGreaterEqual(tag, 0)
                self.assertLessEqual(tag, max_tag)

    def test_all_valid_configs_invariants(self):
        checked_steps = 0
        valid_configs = []
        for capacity in CAPACITIES:
            for block_size in BLOCK_SIZES:
                for ways in ASSOCIATIVITIES:
                    for replacement in REPLACEMENTS:
                        config = {
                            "addressBits": 8, "capacityBytes": capacity, "blockSize": block_size,
                            "associativity": ways, "replacement": replacement,
                        }
                        try:
                            layout = derive_layout(config)
                        except CacheSpecError:
                            continue
                        valid_configs.append((config, layout))
        self.assertEqual(len(valid_configs), 84)  # 42 种合法的映射/路数 × 2 种替换策略

        for index, (config, layout) in enumerate(valid_configs):
            rng = random.Random(20261223 + index)
            traces = [
                list(range(64)),
                [((i * 8) % 256) for i in range(64)],
                [0x00, 0x20, 0x40, 0x60] * 16,
                [rng.randrange(256) for _ in range(48)],
            ]
            for trace in traces:
                result = simulate(config, trace)
                self.assertEqual(len(result["steps"]), len(trace))
                self._assert_sets_valid(layout, result["initialSets"])
                previous = result["initialSets"]
                hits = misses = 0
                for i, step in enumerate(result["steps"]):
                    address = trace[i]
                    fields = extract_fields(layout, address)
                    self.assertEqual((step["tag"], step["index"], step["offset"]), (
                        fields["tag"], fields["index"], fields["offset"]))
                    self.assertEqual(step["address"], address)
                    self.assertEqual(step["step"], i + 1)
                    self.assertEqual(step["blockStart"], address - fields["offset"])
                    self.assertEqual(step["blockEnd"], step["blockStart"] + layout["blockSize"] - 1)
                    self.assertLessEqual(step["blockStart"], address)
                    self.assertLessEqual(address, step["blockEnd"])
                    self.assertEqual(step["orderBefore"], previous[fields["index"]]["order"])
                    after = step["setsAfter"]
                    self._assert_sets_valid(layout, after)
                    self.assertEqual(step["orderAfter"], after[fields["index"]]["order"])
                    # 只有目标组发生变化。
                    for set_index in range(layout["setCount"]):
                        if set_index != fields["index"]:
                            self.assertEqual(after[set_index], previous[set_index])
                    before_set = previous[fields["index"]]
                    target_after = after[fields["index"]]
                    if step["hit"]:
                        hits += 1
                        self.assertEqual(step["matchedWay"], step["way"])
                        self.assertEqual(before_set["ways"][step["way"]], fields["tag"])
                        self.assertIsNone(step["evictedTag"])
                        self.assertIsNone(step["evictedWay"])
                        self.assertEqual(step["orderAfter"], target_after["order"])
                        if config["replacement"] == "lru":
                            expected_order = [w for w in before_set["order"] if w != step["way"]] + [step["way"]]
                        else:
                            expected_order = before_set["order"]
                        self.assertEqual(step["orderAfter"], expected_order)
                    else:
                        misses += 1
                        self.assertIsNone(step["matchedWay"])
                        self.assertNotIn(fields["tag"], [t for t in before_set["ways"] if t is not None])
                        self.assertEqual(target_after["ways"][step["way"]], fields["tag"])
                        if len(before_set["order"]) < layout["associativity"]:
                            self.assertIsNone(step["evictedTag"])
                            self.assertIsNone(step["evictedWay"])
                            self.assertIsNone(before_set["ways"][step["way"]])
                            # 空闲路优先选编号最小者。
                            free = [w for w, tag in enumerate(before_set["ways"]) if tag is None]
                            self.assertEqual(step["way"], min(free))
                            self.assertEqual(step["orderAfter"], before_set["order"] + [step["way"]])
                        else:
                            self.assertEqual(step["evictedWay"], before_set["order"][0])
                            self.assertEqual(step["way"], step["evictedWay"])
                            self.assertEqual(step["evictedTag"], before_set["ways"][step["evictedWay"]])
                            self.assertEqual(step["evictedStart"], (
                                (step["evictedTag"] * layout["setCount"] + fields["index"]) * layout["blockSize"]
                            ))
                            self.assertEqual(
                                step["evictedEnd"], step["evictedStart"] + layout["blockSize"] - 1
                            )
                            self.assertEqual(step["orderAfter"], before_set["order"][1:] + [step["way"]])
                    self.assertEqual((step["hits"], step["misses"]), (hits, misses))
                    self.assertEqual(hits + misses, i + 1)
                    previous = after
                    checked_steps += 1

                self.assertEqual(result["summary"]["hits"], hits)
                self.assertEqual(result["summary"]["misses"], misses)
                self.assertEqual(result["summary"]["accesses"], len(trace))
                self.assertAlmostEqual(result["summary"]["hitRate"], hits / len(trace))
                self.assertAlmostEqual(result["summary"]["missRate"], misses / len(trace))
                self.assertAlmostEqual(
                    result["summary"]["amat"], 1 + (misses / len(trace)) * 50
                )
                self.assertEqual(previous, result["steps"][-1]["setsAfter"])
        # 84 个配置 × 4 条轨迹，共检查 20,160 个访问步骤。
        self.assertEqual(checked_steps, 84 * (64 + 64 + 64 + 48))


if __name__ == "__main__":
    unittest.main(verbosity=2)
