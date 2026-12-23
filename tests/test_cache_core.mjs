/**
 * CacheLab：从 index.html 抽取内联的 cache-core，与 Python 参考模型生成的
 * tests/vectors.json 做逐步对拍。只使用 Node 内置模块，无需 npm install。
 *
 * 运行：node --test tests/test_cache_core.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const coreMatch = html.match(/<script\s+id="cache-core">([\s\S]*?)<\/script>/);
assert.ok(coreMatch, "index.html 中应存在 <script id=\"cache-core\"> 内联核心");
// 使用 new Function 在当前 realm 执行，避免 vm 跨 realm 的数组原型导致 deepStrictEqual 误报。
const moduleShell = { exports: {} };
const factory = new Function("module", "exports", coreMatch[1] + "\n//# sourceURL=index.html#cache-core");
factory(moduleShell, moduleShell.exports);
const Core = moduleShell.exports;
assert.ok(Core && typeof Core.simulate === "function", "应能从 index.html 加载 JS 核心");
const vectors = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "vectors.json"), "utf8"));

const STEP_KEYS = [
  "step", "address", "tag", "index", "offset", "hit", "way", "matchedWay",
  "evictedTag", "evictedWay", "evictedStart", "evictedEnd",
  "blockStart", "blockEnd", "orderBefore", "orderAfter", "hits", "misses",
];
const pickStep = (step) => Object.fromEntries(STEP_KEYS.map((key) => [key, step[key]]));
const close = (actual, expected) => {
  assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);
};

test("核心导出与默认参数", () => {
  for (const name of ["deriveLayout", "getSetAssociativeWays", "extractFields", "parseTrace", "metrics", "simulate"]) {
    assert.equal(typeof Core[name], "function", name);
  }
  assert.deepEqual({ ...Core.DEFAULT_CONFIG }, {
    addressBits: 8, capacityBytes: 64, blockSize: 8, associativity: 2, replacement: "lru",
  });
  assert.equal(Core.MAX_TRACE_ACCESSES, 64);
  const layout = Core.deriveLayout(Core.DEFAULT_CONFIG);
  assert.equal(layout.ok, true);
  assert.deepEqual({
    blockCount: layout.layout.blockCount, setCount: layout.layout.setCount,
    offsetBits: layout.layout.offsetBits, indexBits: layout.layout.indexBits, tagBits: layout.layout.tagBits,
  }, { blockCount: 8, setCount: 4, offsetBits: 3, indexBits: 2, tagBits: 3 });
});

test("向量元信息与覆盖数量", () => {
  assert.equal(vectors.meta.validConfigCount, 84);
  assert.equal(vectors.meta.caseCount, vectors.cases.length);
  assert.equal(vectors.cases.length, 92);
  assert.ok(vectors.cases.length >= 90);
  for (const preset of Core.PRESETS) {
    assert.ok(vectors.cases.some((item) => item.name === "preset-" + preset.id), "缺少示例向量：" + preset.id);
  }
});

test("组相联路数候选按总块数动态给出", () => {
  assert.deepEqual(Core.getSetAssociativeWays(1), []);
  assert.deepEqual(Core.getSetAssociativeWays(2), []);
  assert.deepEqual(Core.getSetAssociativeWays(4), [2]);
  assert.deepEqual(Core.getSetAssociativeWays(8), [2, 4]);
  assert.deepEqual(Core.getSetAssociativeWays(16), [2, 4, 8]);
  assert.deepEqual(Core.getSetAssociativeWays(32), [2, 4, 8, 16]);
  assert.deepEqual(Core.getSetAssociativeWays(3), []);
});

test("直接、组相联与全相联映射可由 associativity 唯一表示", () => {
  const base = { ...Core.DEFAULT_CONFIG };
  const direct = Core.deriveLayout({ ...base, associativity: 1 });
  const set4 = Core.deriveLayout({ ...base, associativity: 4 });
  const full = Core.deriveLayout({ ...base, associativity: 8 });
  assert.equal(direct.ok, true);
  assert.equal(direct.layout.setCount, 8);
  assert.equal(direct.layout.associativity, 1);
  assert.equal(set4.ok, true);
  assert.equal(set4.layout.setCount, 2);
  assert.equal(set4.layout.associativity, 4);
  assert.equal(full.ok, true);
  assert.equal(full.layout.setCount, 1);
  assert.equal(full.layout.indexBits, 0);
  assert.equal(full.layout.associativity, 8);
  // 最大块数 32（128 B / 4 B 块）时，全相联就是 32 路、1 组。
  const full32 = Core.deriveLayout({ ...base, capacityBytes: 128, blockSize: 4, associativity: 32 });
  assert.equal(full32.ok, true);
  assert.equal(full32.layout.blockCount, 32);
  assert.equal(full32.layout.setCount, 1);
  assert.equal(full32.layout.indexBits, 0);
  assert.equal(full32.layout.associativity, 32);
});

for (const vectorCase of vectors.cases) {
  test("Python ↔ JS 对拍 · " + vectorCase.name, () => {
    const derived = Core.deriveLayout(vectorCase.config);
    assert.equal(derived.ok, true, derived.error);
    assert.deepEqual(derived.layout, vectorCase.expected.layout);
    const result = Core.simulate(vectorCase.config, vectorCase.trace);
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.layout, vectorCase.expected.layout);
    assert.equal(result.steps.length, vectorCase.trace.length);
    assert.equal(result.steps.map((step) => (step.hit ? "H" : "M")).join(""), vectorCase.expected.outcomes);
    assert.deepEqual(result.steps.map(pickStep), vectorCase.expected.stepSummaries);
    assert.deepEqual(result.steps.at(-1).setsAfter, vectorCase.expected.finalSets);
    assert.equal(result.summary.hits, vectorCase.expected.summary.hits);
    assert.equal(result.summary.misses, vectorCase.expected.summary.misses);
    assert.equal(result.summary.accesses, vectorCase.trace.length);
    close(result.summary.hitRate, vectorCase.expected.summary.hitRate);
    close(result.summary.missRate, vectorCase.expected.summary.missRate);
    close(result.summary.amat, vectorCase.expected.summary.amat);
    // 每一步的完整快照应满足基本不变量：order 恰好覆盖所有有效路、组内 Tag 唯一。
    for (const step of result.steps) {
      assert.equal(step.setsAfter.length, result.layout.setCount);
      for (const cacheSet of step.setsAfter) {
        const valid = cacheSet.ways.map((tag, way) => (tag === null ? null : way)).filter((way) => way !== null);
        assert.equal(cacheSet.ways.length, result.layout.associativity);
        assert.deepEqual([...cacheSet.order].sort((a, b) => a - b), valid);
        assert.equal(new Set(cacheSet.order).size, cacheSet.order.length);
        const tags = cacheSet.ways.filter((tag) => tag !== null);
        assert.equal(new Set(tags).size, tags.length);
      }
    }
  });
}

test("parseTrace 与 Python 参考一致（合法与非法输入）", () => {
  for (const item of vectors.parseCases) {
    const result = Core.parseTrace(item.text);
    assert.equal(result.ok, item.ok, JSON.stringify(item.text).slice(0, 100));
    if (item.ok) {
      assert.deepEqual(result.addresses, item.addresses);
    } else {
      assert.equal(typeof result.error, "string");
      assert.ok(result.error.length > 0);
    }
  }
});

test("parseTrace 的错误信息可定位到具体项", () => {
  assert.match(Core.parseTrace("0x00, nope, 0x04").error, /第 2 项/);
  assert.match(Core.parseTrace("0x00, 0x100").error, /超出 8 位/);
  assert.match(Core.parseTrace("   ").error, /为空/);
  assert.match(Core.parseTrace(Array(65).fill("0").join(" ")).error, /最多 64/);
});

test("metrics：AMAT = 命中时间 + 缺失率 × 缺失代价", () => {
  const m = Core.metrics(4, 3, 1, 1, 50);
  assert.equal(m.hitRate, 0.75);
  assert.equal(m.missRate, 0.25);
  assert.equal(m.amat, 13.5);
  const empty = Core.metrics(0, 0, 0);
  assert.equal(empty.hitRate, null);
  assert.equal(empty.missRate, null);
  assert.equal(empty.amat, null);
  assert.equal(Core.metrics(4, 3, 1, 1, 100).amat, 26);
  assert.throws(() => Core.metrics(4, 2, 1));
});

test("非法配置被拒绝（与页面约束一致）", () => {
  const base = { ...Core.DEFAULT_CONFIG };
  for (const change of [
    { associativity: 4, capacityBytes: 32, blockSize: 16 },
    { capacityBytes: 48 }, { blockSize: 6 }, { associativity: 3 }, { replacement: "clock" }, { addressBits: 5 },
  ]) {
    assert.equal(Core.deriveLayout({ ...base, ...change }).ok, false, JSON.stringify(change));
  }
  assert.equal(Core.simulate({ ...base, blockSize: 6 }, [0]).ok, false);
  assert.equal(Core.simulate(base, []).ok, false);
  assert.equal(Core.simulate(base, [256]).ok, false);
  assert.equal(Core.deriveLayout({ ...base, capacityBytes: 32, blockSize: 8, associativity: 4 }).layout.indexBits, 0);
});

test("内置示例与核心预设保持一致（默认配置结果）", () => {
  const expected = { locality: "MHMHMHMH", loop: "MMMMHHHHHHHH", full: "MMMMMMMMHHMH", conflict: "MMMMMMMM", fork: "MMHMH" };
  assert.equal(Core.PRESETS.length, 5);
  for (const preset of Core.PRESETS) {
    const parsed = Core.parseTrace(preset.traceText);
    assert.equal(parsed.ok, true, preset.id);
    const result = Core.simulate(Core.DEFAULT_CONFIG, parsed.addresses);
    assert.equal(result.ok, true);
    assert.equal(result.steps.map((step) => (step.hit ? "H" : "M")).join(""), expected[preset.id], preset.id);
  }
  assert.ok(Core.PRESETS.some((preset) => preset.id === Core.DEFAULT_PRESET_ID));
  const forkFifo = Core.simulate({ ...Core.DEFAULT_CONFIG, replacement: "fifo" }, [0x00, 0x20, 0x00, 0x40, 0x00]);
  assert.equal(forkFifo.steps.map((step) => (step.hit ? "H" : "M")).join(""), "MMHMM");
});

test("simulate 不修改传入的 config 与 addresses（纯函数）", () => {
  const config = { ...Core.DEFAULT_CONFIG };
  const trace = Object.freeze([0x00, 0x20, 0x00, 0x40, 0x00]);
  const before = JSON.stringify(config);
  const result = Core.simulate(config, trace);
  assert.equal(result.ok, true);
  assert.equal(JSON.stringify(config), before);
  assert.deepEqual(trace, [0x00, 0x20, 0x00, 0x40, 0x00]);
  // 修改返回结果中的快照不应污染下一步或原始输入。
  result.steps[0].setsAfter[0].ways[0] = 99;
  const again = Core.simulate(config, [0x00, 0x20, 0x00, 0x40, 0x00]);
  assert.deepEqual(again.steps[0].setsAfter[0].ways, [0, null]);
});

test("默认 LRU 与 FIFO 在分岔用例上的差异符合模型约定", () => {
  const trace = [0x00, 0x20, 0x00, 0x40, 0x00];
  const lru = Core.simulate(Core.DEFAULT_CONFIG, trace);
  const fifo = Core.simulate({ ...Core.DEFAULT_CONFIG, replacement: "fifo" }, trace);
  assert.equal(lru.steps.map((s) => (s.hit ? "H" : "M")).join(""), "MMHMH");
  assert.equal(fifo.steps.map((s) => (s.hit ? "H" : "M")).join(""), "MMHMM");
  assert.equal(lru.steps[3].evictedTag, 1);
  assert.equal(fifo.steps[3].evictedTag, 0);
  assert.equal(lru.steps[2].orderAfter.at(-1), lru.steps[2].way);
  assert.deepEqual(fifo.steps[2].orderAfter, fifo.steps[2].orderBefore);
});
