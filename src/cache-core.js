/* ------------------------------------------------------------------
   CacheCore — 纯逻辑核心（无 DOM、无依赖）。
   与 reference/cache_ref.py 是同一规格的两份实现，tests/ 中做对拍。
   数据形状：layout / sets: {ways:[tag|null...], order:[way...]}
   order 的方向统一为“旧 → 新”：LRU 是最近使用顺序，FIFO 是进入顺序。
   ------------------------------------------------------------------ */
(function (global) {
  "use strict";

  const MAX_TRACE_ACCESSES = 64;
  const DEFAULT_PRESET_ID = "full";
  const DEFAULT_CONFIG = Object.freeze({
    addressBits: 8,
    capacityBytes: 64,
    blockSize: 8,
    associativity: 2,
    replacement: "lru",
  });

  // associativity 仍是核心的数值参数：1=直接映射，blockCount=全相联，
  // 介于两者之间的 2 的幂（2,4,...）属于组相联。映射方式是 UI 层的选择。
  const OPTIONS = Object.freeze({
    capacityBytes: [32, 64, 128],
    blockSize: [4, 8, 16, 32],
    mapping: ["direct", "full", "set"],
    replacement: ["lru", "fifo"],
  });

  const PRESETS = [
    {
      id: "locality",
      name: "空间局部性",
      hint: "默认参数下，相邻字节共享同一个块：Offset 在变，Tag 和 Index 不变。",
      traceText: "0x00, 0x04, 0x08, 0x0C, 0x10, 0x14, 0x18, 0x1C",
    },
    {
      id: "loop",
      name: "循环复用",
      hint: "同一小组地址反复出现：观察冷启动之后，时间局部性带来的命中。",
      traceText: "0x00, 0x08, 0x10, 0x18, 0x00, 0x08, 0x10, 0x18, 0x00, 0x08, 0x10, 0x18",
    },
    {
      id: "full",
      name: "填满之后",
      hint: "先填满可用空间，再引入新块：观察组满时淘汰哪个旧块。",
      traceText: "0x00, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30, 0x38, 0x00, 0x08, 0x40, 0x00",
    },
    {
      id: "conflict",
      name: "步长冲突",
      hint: "四个块以 0x20 为步长：默认参数下争用同一组，试试切换成全相联映射或调整组相联路数。",
      traceText: "0x00, 0x20, 0x40, 0x60, 0x00, 0x20, 0x40, 0x60",
    },
    {
      id: "fork",
      name: "LRU / FIFO 分岔",
      hint: "默认参数下，最后一次访问 LRU 命中、FIFO 缺失：切换替换策略对照。",
      traceText: "0x00, 0x20, 0x00, 0x40, 0x00",
    },
  ];

  function fail(error) {
    return { ok: false, error: error };
  }

  function isInt(value) {
    return typeof value === "number" && Number.isInteger(value);
  }

  function isPowerOfTwo(value) {
    return isInt(value) && value > 0 && value <= 0x40000000 && (value & (value - 1)) === 0;
  }

  /**
   * 返回给定块数下合法的组相联路数：2 的幂，且 2 <= ways < blockCount
   * （至少两组、每组至少两路，才能称为多路组相联）。
   * 例如 blockCount=32 时返回 [2, 4, 8, 16]。
   */
  function getSetAssociativeWays(blockCount) {
    if (!isInt(blockCount) || blockCount < 4 || !isPowerOfTwo(blockCount)) {
      return [];
    }
    const ways = [];
    for (let candidate = 2; candidate < blockCount; candidate *= 2) {
      ways.push(candidate);
    }
    return ways;
  }

  function deriveLayout(config) {
    if (!config || typeof config !== "object") {
      return fail("缺少配置对象");
    }
    const keys = ["addressBits", "capacityBytes", "blockSize", "associativity", "replacement"];
    for (const key of keys) {
      if (!(key in config)) {
        return fail("缺少配置项：" + key);
      }
    }
    const addressBits = config.addressBits;
    const capacity = config.capacityBytes;
    const blockSize = config.blockSize;
    const ways = config.associativity;
    const replacement = config.replacement;
    if (![addressBits, capacity, blockSize, ways].every(isInt)) {
      return fail("地址位宽、容量、块大小和相联度必须是整数");
    }
    if (addressBits < 1 || addressBits > 16) {
      return fail("addressBits 必须在 1–16 之间");
    }
    if (replacement !== "lru" && replacement !== "fifo") {
      return fail("replacement 只能是 lru 或 fifo");
    }
    if (!isPowerOfTwo(capacity)) {
      return fail("capacityBytes 必须是 2 的幂");
    }
    if (!isPowerOfTwo(blockSize)) {
      return fail("blockSize 必须是 2 的幂");
    }
    if (!isPowerOfTwo(ways)) {
      return fail("associativity 必须是 2 的幂");
    }
    if (capacity < blockSize) {
      return fail("Cache 容量不能小于块大小");
    }
    const blockCount = capacity / blockSize;
    if (ways > blockCount || blockCount % ways !== 0) {
      return fail("相联度不能超过总块数，且必须整除总块数");
    }
    const setCount = blockCount / ways;
    const offsetBits = Math.log2(blockSize);
    const indexBits = Math.log2(setCount);
    const tagBits = addressBits - offsetBits - indexBits;
    if (tagBits < 1) {
      return fail("Tag 位宽至少为 1；请减小容量/块大小或增加地址位宽");
    }
    return {
      ok: true,
      layout: {
        addressBits: addressBits,
        capacityBytes: capacity,
        blockSize: blockSize,
        associativity: ways,
        replacement: replacement,
        blockCount: blockCount,
        setCount: setCount,
        offsetBits: offsetBits,
        indexBits: indexBits,
        tagBits: tagBits,
      },
    };
  }

  function extractFields(layout, address) {
    if (!isInt(address)) {
      throw new RangeError("address 必须是整数");
    }
    const maxAddress = Math.pow(2, layout.addressBits) - 1;
    if (address < 0 || address > maxAddress) {
      throw new RangeError("地址 " + address + " 超出 " + layout.addressBits + " 位范围");
    }
    return {
      offset: address % layout.blockSize,
      index: Math.floor(address / layout.blockSize) % layout.setCount,
      tag: Math.floor(address / (layout.blockSize * layout.setCount)),
    };
  }

  const TOKEN_RE = /^(?:\d+|0[xX][0-9a-fA-F]+)$/;

  function parseTrace(text, options) {
    const settings = options || {};
    const addressBits = settings.addressBits === undefined ? 8 : settings.addressBits;
    const maxAccesses = settings.maxAccesses === undefined ? MAX_TRACE_ACCESSES : settings.maxAccesses;
    if (typeof text !== "string") {
      return fail("访问序列必须是文本");
    }
    if (!isInt(addressBits) || addressBits < 1) {
      return fail("addressBits 不合法");
    }
    const normalized = text.replace(/[，；、;]/g, " ");
    const trimmed = normalized.trim();
    const tokens = trimmed ? trimmed.split(/[\s,]+/).filter(Boolean) : [];
    if (tokens.length === 0) {
      return fail("访问序列为空：请输入至少一个地址。");
    }
    if (tokens.length > maxAccesses) {
      return fail("访问序列最多 " + maxAccesses + " 个地址（当前 " + tokens.length + " 个）。");
    }
    const maxValue = Math.pow(2, addressBits) - 1;
    const addresses = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      const shown = token.length > 24 ? token.slice(0, 20) + "…" : token;
      if (!TOKEN_RE.test(token)) {
        return fail(
          "第 " + (i + 1) + " 项“" + shown + "”无法识别：请使用十进制或 0x 开头的十六进制整数。"
        );
      }
      let value;
      if (token.slice(0, 2).toLowerCase() === "0x") {
        value = parseInt(token.slice(2), 16);
      } else {
        value = Number(token);
      }
      if (!Number.isSafeInteger(value) || value > maxValue) {
        return fail(
          "第 " + (i + 1) + " 项“" + shown + "”超出 " + addressBits + " 位地址范围（0–" + maxValue + "）。"
        );
      }
      addresses.push(value);
    }
    return { ok: true, addresses: addresses };
  }

  function metrics(accesses, hits, misses, hitTime, missPenalty) {
    const h = hitTime === undefined ? 1 : hitTime;
    const p = missPenalty === undefined ? 50 : missPenalty;
    if (accesses < 0 || hits < 0 || misses < 0 || hits + misses !== accesses) {
      throw new Error("hits + misses 必须等于 accesses");
    }
    if (h < 0 || p < 0) {
      throw new Error("hit_time 与 miss_penalty 不能为负");
    }
    if (accesses === 0) {
      return { accesses: 0, hits: 0, misses: 0, hitRate: null, missRate: null, amat: null };
    }
    const missRate = misses / accesses;
    return {
      accesses: accesses,
      hits: hits,
      misses: misses,
      hitRate: hits / accesses,
      missRate: missRate,
      amat: h + missRate * p,
    };
  }

  function copySets(sets) {
    return sets.map(function (item) {
      return { ways: item.ways.slice(), order: item.order.slice() };
    });
  }

  function simulate(config, addresses) {
    const derived = deriveLayout(config);
    if (!derived.ok) {
      return derived;
    }
    const layout = derived.layout;
    if (!Array.isArray(addresses)) {
      return fail("地址序列必须是数组");
    }
    if (addresses.length === 0) {
      return fail("地址序列不能为空");
    }
    if (addresses.length > MAX_TRACE_ACCESSES) {
      return fail("地址序列最多 " + MAX_TRACE_ACCESSES + " 项");
    }
    const maxAddress = Math.pow(2, layout.addressBits) - 1;
    for (let i = 0; i < addresses.length; i += 1) {
      if (!isInt(addresses[i])) {
        return fail("第 " + (i + 1) + " 个地址必须是整数");
      }
      if (addresses[i] < 0 || addresses[i] > maxAddress) {
        return fail("第 " + (i + 1) + " 个地址 " + addresses[i] + " 超出范围 0–" + maxAddress);
      }
    }

    const waysCount = layout.associativity;
    const setCount = layout.setCount;
    const blockSize = layout.blockSize;
    const replacement = layout.replacement;
    const sets = [];
    for (let s = 0; s < setCount; s += 1) {
      sets.push({ ways: new Array(waysCount).fill(null), order: [] });
    }
    const initialSets = copySets(sets);
    const steps = [];
    let hits = 0;
    let misses = 0;

    for (let n = 0; n < addresses.length; n += 1) {
      const address = addresses[n];
      const offset = address % blockSize;
      const index = Math.floor(address / blockSize) % setCount;
      const tag = Math.floor(address / (blockSize * setCount));
      const target = sets[index];
      const orderBefore = target.order.slice();
      let hitWay = null;
      for (let w = 0; w < waysCount; w += 1) {
        if (target.ways[w] === tag) {
          hitWay = w;
          break;
        }
      }
      let way;
      let evictedTag = null;
      let evictedWay = null;
      let evictedStart = null;
      let evictedEnd = null;

      if (hitWay !== null) {
        hits += 1;
        way = hitWay;
        if (replacement === "lru") {
          target.order.splice(target.order.indexOf(way), 1);
          target.order.push(way);
        }
      } else {
        misses += 1;
        if (target.order.length < waysCount) {
          way = target.ways.indexOf(null);
          target.ways[way] = tag;
          target.order.push(way);
        } else {
          way = target.order[0];
          evictedWay = way;
          evictedTag = target.ways[way];
          evictedStart = (evictedTag * setCount + index) * blockSize;
          evictedEnd = evictedStart + blockSize - 1;
          target.ways[way] = tag;
          target.order = target.order.slice(1).concat(way);
        }
      }

      const blockStart = address - offset;
      steps.push({
        step: n + 1,
        address: address,
        tag: tag,
        index: index,
        offset: offset,
        hit: hitWay !== null,
        way: way,
        matchedWay: hitWay,
        evictedTag: evictedTag,
        evictedWay: evictedWay,
        evictedStart: evictedStart,
        evictedEnd: evictedEnd,
        blockStart: blockStart,
        blockEnd: blockStart + blockSize - 1,
        orderBefore: orderBefore,
        orderAfter: target.order.slice(),
        setsAfter: copySets(sets),
        hits: hits,
        misses: misses,
      });
    }

    return {
      ok: true,
      layout: layout,
      initialSets: initialSets,
      steps: steps,
      summary: metrics(addresses.length, hits, misses),
    };
  }

  const CacheCore = {
    MAX_TRACE_ACCESSES: MAX_TRACE_ACCESSES,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    DEFAULT_PRESET_ID: DEFAULT_PRESET_ID,
    OPTIONS: OPTIONS,
    PRESETS: PRESETS,
    deriveLayout: deriveLayout,
    getSetAssociativeWays: getSetAssociativeWays,
    extractFields: extractFields,
    parseTrace: parseTrace,
    metrics: metrics,
    simulate: simulate,
  };

  global.CacheCore = CacheCore;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = CacheCore;
  }
})(typeof window !== "undefined" ? window : globalThis);