"""CacheLab 的独立 Python 参考模型（仅使用标准库）。

该模块不参与网页运行，只作为验证用的“第二实现”：
  1. tests/test_cache_ref.py 用人工计算的黄金用例和性质测试校验它；
  2. tests/generate_vectors.py 用它生成向量，再与 index.html 中的 JS 核心对拍。

模型边界：单级数据 Cache、只读访问、地址按字节编址。
地址字段：| Tag | Index | Offset |，Offset 在最低位。
替换策略：LRU（命中刷新最近使用顺序）、FIFO（只有载入改变顺序）。
空闲路优先选编号最小者；组满后淘汰各自队列首部。
"""

from __future__ import annotations

import re
from typing import Any, Mapping, Sequence

MAX_TRACE_ACCESSES = 64
SUPPORTED_ADDRESS_BITS = 8


class CacheSpecError(ValueError):
    """配置不合法。"""


class TraceParseError(ValueError):
    """访问序列无法解析。"""


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _power_of_two(value: int) -> bool:
    return value > 0 and (value & (value - 1)) == 0


def _log2(value: int) -> int:
    return value.bit_length() - 1


def derive_layout(config: Mapping[str, Any]) -> dict[str, Any]:
    """校验配置并返回规范化后的布局参数（位宽、组数、块数等）。"""
    required = (
        "addressBits",
        "capacityBytes",
        "blockSize",
        "associativity",
        "replacement",
    )
    for key in required:
        if key not in config:
            raise CacheSpecError(f"缺少配置项：{key}")

    address_bits = config["addressBits"]
    capacity = config["capacityBytes"]
    block_size = config["blockSize"]
    ways = config["associativity"]
    replacement = config["replacement"]

    for name, value in (
        ("addressBits", address_bits),
        ("capacityBytes", capacity),
        ("blockSize", block_size),
        ("associativity", ways),
    ):
        if not _is_int(value):
            raise CacheSpecError(f"{name} 必须是整数")
    if not 1 <= address_bits <= 16:
        raise CacheSpecError("addressBits 必须在 1–16 之间")
    if replacement not in ("lru", "fifo"):
        raise CacheSpecError("replacement 只能是 lru 或 fifo")
    if not _power_of_two(capacity):
        raise CacheSpecError("capacityBytes 必须是 2 的幂")
    if not _power_of_two(block_size):
        raise CacheSpecError("blockSize 必须是 2 的幂")
    if not _power_of_two(ways):
        raise CacheSpecError("associativity 必须是 2 的幂")
    if capacity < block_size:
        raise CacheSpecError("Cache 容量不能小于块大小")
    block_count = capacity // block_size
    if ways > block_count or block_count % ways != 0:
        raise CacheSpecError("相联度不能超过总块数，且必须整除总块数")
    set_count = block_count // ways
    offset_bits = _log2(block_size)
    index_bits = _log2(set_count)
    tag_bits = address_bits - offset_bits - index_bits
    if tag_bits < 1:
        raise CacheSpecError("Tag 位宽至少为 1；请减小容量/块大小或增加地址位宽")

    return {
        "addressBits": address_bits,
        "capacityBytes": capacity,
        "blockSize": block_size,
        "associativity": ways,
        "replacement": replacement,
        "blockCount": block_count,
        "setCount": set_count,
        "offsetBits": offset_bits,
        "indexBits": index_bits,
        "tagBits": tag_bits,
    }


def extract_fields(layout: Mapping[str, Any], address: int) -> dict[str, int]:
    """按 | Tag | Index | Offset | 从地址中取出三个字段。"""
    if not _is_int(address):
        raise ValueError("address 必须是整数")
    max_address = (1 << layout["addressBits"]) - 1
    if not 0 <= address <= max_address:
        raise ValueError(f"地址 {address} 超出 {layout['addressBits']} 位范围")
    offset_bits = layout["offsetBits"]
    index_bits = layout["indexBits"]
    offset = address & (layout["blockSize"] - 1)
    index = (address >> offset_bits) & (layout["setCount"] - 1) if index_bits else 0
    tag = address >> (offset_bits + index_bits)
    return {"tag": tag, "index": index, "offset": offset}


_TOKEN_RE = re.compile(r"^(?:\d+|0[xX][0-9a-fA-F]+)$")


def parse_trace(
    text: str, address_bits: int = SUPPORTED_ADDRESS_BITS, max_accesses: int = MAX_TRACE_ACCESSES
) -> list[int]:
    """解析访问序列：十进制或 0x 开头的十六进制，空白/逗号/分号分隔。"""
    if not isinstance(text, str):
        raise TraceParseError("访问序列必须是文本")
    if not _is_int(address_bits) or address_bits < 1:
        raise TraceParseError("address_bits 不合法")
    normalized = text.replace("，", " ").replace("；", " ").replace("、", " ").replace(";", " ")
    tokens = [token for token in re.split(r"[\s,]+", normalized.strip()) if token]
    if not tokens:
        raise TraceParseError("访问序列为空：请输入至少一个地址。")
    if len(tokens) > max_accesses:
        raise TraceParseError(f"访问序列最多 {max_accesses} 个地址（当前 {len(tokens)} 个）。")
    max_value = (1 << address_bits) - 1
    addresses: list[int] = []
    for number, token in enumerate(tokens, start=1):
        if not _TOKEN_RE.fullmatch(token):
            display = token if len(token) <= 24 else token[:20] + "…"
            raise TraceParseError(
                f"第 {number} 项“{display}”无法识别：请使用十进制或 0x 开头的十六进制整数。"
            )
        value = int(token, 16) if token.lower().startswith("0x") else int(token, 10)
        if value > max_value:
            display = token if len(token) <= 24 else token[:20] + "…"
            raise TraceParseError(
                f"第 {number} 项“{display}”={value} 超出 {address_bits} 位地址范围（0–{max_value}）。"
            )
        addresses.append(value)
    return addresses


def metrics(
    accesses: int, hits: int, misses: int, hit_time: float = 1, miss_penalty: float = 50
) -> dict[str, Any]:
    """根据前缀统计量计算命中率与 AMAT = hitTime + missRate × missPenalty。"""
    if accesses < 0 or hits < 0 or misses < 0 or hits + misses != accesses:
        raise ValueError("hits + misses 必须等于 accesses")
    if hit_time < 0 or miss_penalty < 0:
        raise ValueError("hit_time 与 miss_penalty 不能为负")
    if accesses == 0:
        hit_rate = miss_rate = amat = None
    else:
        hit_rate = hits / accesses
        miss_rate = misses / accesses
        amat = hit_time + miss_rate * miss_penalty
    return {
        "accesses": accesses,
        "hits": hits,
        "misses": misses,
        "hitRate": hit_rate,
        "missRate": miss_rate,
        "amat": amat,
    }


def _copy_sets(sets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"ways": list(item["ways"]), "order": list(item["order"])} for item in sets]


def simulate(config: Mapping[str, Any], addresses: Sequence[int]) -> dict[str, Any]:
    """执行只读访问序列，返回逐步轨迹、快照与最终统计。"""
    layout = derive_layout(config)
    ways_count = layout["associativity"]
    set_count = layout["setCount"]
    block_size = layout["blockSize"]
    set_mask = set_count - 1
    offset_mask = block_size - 1
    replacement = layout["replacement"]
    max_address = (1 << layout["addressBits"]) - 1

    addresses = list(addresses)
    if not addresses:
        raise ValueError("地址序列不能为空")
    if len(addresses) > MAX_TRACE_ACCESSES:
        raise ValueError(f"地址序列最多 {MAX_TRACE_ACCESSES} 项")
    for i, address in enumerate(addresses, start=1):
        if not _is_int(address):
            raise ValueError(f"第 {i} 个地址必须是整数")
        if not 0 <= address <= max_address:
            raise ValueError(f"第 {i} 个地址 {address} 超出范围 0–{max_address}")

    sets: list[dict[str, Any]] = [
        {"ways": [None] * ways_count, "order": []} for _ in range(set_count)
    ]
    initial_sets = _copy_sets(sets)
    steps: list[dict[str, Any]] = []
    hits = 0
    misses = 0

    for step_number, address in enumerate(addresses, start=1):
        offset = address & offset_mask
        index_bits = layout["indexBits"]
        offset_bits = layout["offsetBits"]
        index = ((address >> offset_bits) & set_mask) if index_bits else 0
        tag = address >> (offset_bits + index_bits)
        target = sets[index]
        order_before = list(target["order"])
        hit_way = next(
            (way for way, stored_tag in enumerate(target["ways"]) if stored_tag == tag), None
        )
        evicted_tag = None
        evicted_way = None
        evicted_start = None
        evicted_end = None

        if hit_way is not None:
            hits += 1
            way = hit_way
            if replacement == "lru":
                target["order"].remove(way)
                target["order"].append(way)
        else:
            misses += 1
            hit_way = None
            if len(target["order"]) < ways_count:
                way = next(w for w in range(ways_count) if target["ways"][w] is None)
                target["ways"][way] = tag
                target["order"].append(way)
            else:
                way = target["order"][0]
                evicted_tag = target["ways"][way]
                evicted_way = way
                evicted_start = (evicted_tag * set_count + index) * block_size
                evicted_end = evicted_start + block_size - 1
                target["ways"][way] = tag
                target["order"] = target["order"][1:] + [way]

        block_start = address - offset
        steps.append(
            {
                "step": step_number,
                "address": address,
                "tag": tag,
                "index": index,
                "offset": offset,
                "hit": hit_way is not None,
                "way": way,
                "matchedWay": hit_way,
                "evictedTag": evicted_tag,
                "evictedWay": evicted_way,
                "evictedStart": evicted_start,
                "evictedEnd": evicted_end,
                "blockStart": block_start,
                "blockEnd": block_start + block_size - 1,
                "orderBefore": order_before,
                "orderAfter": list(target["order"]),
                "setsAfter": _copy_sets(sets),
                "hits": hits,
                "misses": misses,
            }
        )

    return {
        "ok": True,
        "layout": layout,
        "initialSets": initial_sets,
        "steps": steps,
        "summary": metrics(len(addresses), hits, misses),
    }


def default_config() -> dict[str, Any]:
    """网页默认参数：64 B、8 B 块、2 路组相联、LRU、8 位地址。"""
    return {
        "addressBits": 8,
        "capacityBytes": 64,
        "blockSize": 8,
        "associativity": 2,
        "replacement": "lru",
    }


if __name__ == "__main__":  # 最小命令行演示：python reference/cache_ref.py
    demo_trace = [0x00, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0x00, 0x08, 0x40, 0x00]
    demo = simulate(default_config(), demo_trace)
    print("CacheLab reference | 64 B / 8 B / 2-way / LRU")
    print("layout:", {k: demo["layout"][k] for k in ("tagBits", "indexBits", "offsetBits", "setCount")})
    for row in demo["steps"]:
        mark = "HIT " if row["hit"] else "MISS"
        extra = f" evict tag={row['evictedTag']}" if row["evictedTag"] is not None else ""
        print(f"{row['step']:>2}. 0x{row['address']:02X}  {mark}  way={row['way']}{extra}")
    print("summary:", demo["summary"])
