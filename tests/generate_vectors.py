"""生成 tests/vectors.json，供 JS 核心与 Python 参考模型对拍。

运行：在 cachelab 目录执行
    python tests/generate_vectors.py
不修改任何源文件；结果完全由参考模型和固定种子决定，可重复生成。
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from reference.cache_ref import (  # noqa: E402
    CacheSpecError,
    TraceParseError,
    default_config,
    derive_layout,
    parse_trace,
    simulate,
)

CAPACITIES = (32, 64, 128)
BLOCK_SIZES = (4, 8, 16, 32)
# 覆盖直接映射、组相联（2/4/8/16 路）与全相联（等于当前总块数）。
ASSOCIATIVITIES = (1, 2, 4, 8, 16, 32)
REPLACEMENTS = ("lru", "fifo")

STEP_KEYS = (
    "step", "address", "tag", "index", "offset", "hit", "way", "matchedWay",
    "evictedTag", "evictedWay", "evictedStart", "evictedEnd",
    "blockStart", "blockEnd", "orderBefore", "orderAfter", "hits", "misses",
)

PRESET_TRACES = {
    "locality": [0x00, 0x04, 0x08, 0x0C, 0x10, 0x14, 0x18, 0x1C],
    "loop": [0x00, 0x08, 0x10, 0x18, 0x00, 0x08, 0x10, 0x18, 0x00, 0x08, 0x10, 0x18],
    "full": [0x00, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0x00, 0x08, 0x40, 0x00],
    "conflict": [0x00, 0x20, 0x40, 0x60, 0x00, 0x20, 0x40, 0x60],
    "fork": [0x00, 0x20, 0x00, 0x40, 0x00],
}


def compact_case(name: str, config: dict, trace: list[int]) -> dict:
    result = simulate(config, trace)
    steps = result["steps"]
    return {
        "name": name,
        "config": dict(config),
        "trace": list(trace),
        "expected": {
            "layout": result["layout"],
            "outcomes": "".join("H" if s["hit"] else "M" for s in steps),
            "stepSummaries": [{key: step[key] for key in STEP_KEYS} for step in steps],
            "finalSets": steps[-1]["setsAfter"],
            "summary": result["summary"],
        },
    }


def valid_configs() -> list[dict]:
    configs = []
    for capacity in CAPACITIES:
        for block_size in BLOCK_SIZES:
            for ways in ASSOCIATIVITIES:
                for replacement in REPLACEMENTS:
                    config = {
                        "addressBits": 8,
                        "capacityBytes": capacity,
                        "blockSize": block_size,
                        "associativity": ways,
                        "replacement": replacement,
                    }
                    try:
                        derive_layout(config)
                    except CacheSpecError:
                        continue
                    configs.append(config)
    return configs


def pattern_trace(index: int) -> list[int]:
    """每个配置对应一种有代表性的确定性轨迹，覆盖冲突、复用和冷启动。"""
    rng = random.Random(20261223 + index)
    mode = index % 4
    if mode == 0:
        return [rng.randrange(256) for _ in range(48)]
    if mode == 1:
        return [(i * 8) % 256 for i in range(48)]
    if mode == 2:
        return [0x00, 0x20, 0x40, 0x60] * 12
    return [(i * 3) % 256 for i in range(48)]


def main() -> int:
    cases: list[dict] = []
    configs = valid_configs()
    for index, config in enumerate(configs):
        name = "all-{idx:02d}-{cap}B-{blk}B-{way}way-{repl}".format(
            idx=index, cap=config["capacityBytes"], blk=config["blockSize"],
            way=config["associativity"], repl=config["replacement"],
        )
        cases.append(compact_case(name, config, pattern_trace(index)))

    # 网页内置示例：全部在默认配置下生成，额外用 FIFO 跑一次分岔示例。
    for name, trace in PRESET_TRACES.items():
        cases.append(compact_case("preset-" + name, default_config(), trace))
    cases.append(
        compact_case("preset-fork-fifo", dict(default_config(), replacement="fifo"),
                     PRESET_TRACES["fork"])
    )

    # 手工黄金用例：默认轨迹的 LRU / FIFO 两侧。
    default_trace = PRESET_TRACES["full"]
    cases.append(
        compact_case("golden-full-fifo", dict(default_config(), replacement="fifo"), default_trace)
    )
    cases.append(
        compact_case(
            "golden-fully-associative",
            {"addressBits": 8, "capacityBytes": 32, "blockSize": 8,
             "associativity": 4, "replacement": "lru"},
            [0x00, 0x20, 0x40, 0x60, 0x00],
        )
    )

    parse_cases = [
        {"text": "0x00，0x08；16\n24、0X0A, 010;255", "ok": True,
         "addresses": [0, 8, 16, 24, 10, 10, 255]},
        {"text": "1 2\t3\r\n4", "ok": True, "addresses": [1, 2, 3, 4]},
        {"text": " ".join(["0"] * 64), "ok": True, "addresses": [0] * 64},
        {"text": "", "ok": False},
        {"text": "   ，；\n ", "ok": False},
        {"text": "ff", "ok": False},
        {"text": "0x1G", "ok": False},
        {"text": "256", "ok": False},
        {"text": "0x100", "ok": False},
        {"text": "-1", "ok": False},
        {"text": " ".join(["0"] * 65), "ok": False},
    ]
    for case in parse_cases:
        if case["ok"]:
            assert parse_trace(case["text"]) == case["addresses"]
        else:
            try:
                parse_trace(case["text"])
            except TraceParseError:
                pass
            else:
                raise AssertionError("expected TraceParseError: " + repr(case["text"]))

    payload = {
        "meta": {
            "description": "CacheLab Python reference -> JS core differential vectors",
            "generator": "tests/generate_vectors.py",
            "reference": "reference/cache_ref.py",
            "validConfigCount": len(configs),
            "caseCount": len(cases),
        },
        "cases": cases,
        "parseCases": parse_cases,
    }
    out = ROOT / "tests" / "vectors.json"
    # 固定 LF，避免 Windows 的 CRLF 导致生成物在不同平台 diff 不一致
    out.write_bytes((json.dumps(payload, ensure_ascii=False, indent=1) + "\n").encode("utf-8"))
    print(f"wrote {out.relative_to(ROOT)}: {len(cases)} cases, {len(parse_cases)} parse cases")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
