/* ------------------------------------------------------------------
   CacheLab UI 层：状态、渲染、事件。
   依赖 index.html 中先加载的纯逻辑 window.CacheCore；不访问网络。
   ------------------------------------------------------------------ */
(function () {
  "use strict";

  const Core = window.CacheCore;
  if (!Core) { return; }

  const $ = function (id) { return document.getElementById(id); };
  const pad = function (value, width) { return String(value).padStart(width, "0"); };
  const binary = function (value, width) { return pad(value.toString(2), width); };
  const formatHex = function (value) { return "0x" + pad(value.toString(16).toUpperCase(), 2); };
  const formatRange = function (start, end) { return formatHex(start) + "–" + formatHex(end); };
  const pct = function (rate) { return (rate * 100).toFixed(1) + "%"; };

  const els = {
    configControls: $("config-controls"),
    setWaysField: $("field-setWays"),
    layoutFormula: $("layout-formula"),
    layoutCounts: $("layout-counts"),
    configNotice: $("config-notice"),
    traceInput: $("trace-input"),
    traceCount: $("trace-count"),
    traceError: $("trace-error"),
    traceDot: $("trace-dot"),
    traceStatus: $("trace-status"),
    applyTrace: $("apply-trace"),
    presets: $("presets"),
    presetHint: $("preset-hint"),
    stepCounter: $("step-counter"),
    btnReset: $("btn-reset"),
    btnPrev: $("btn-prev"),
    btnNext: $("btn-next"),
    btnAuto: $("btn-auto"),
    stepTrack: $("step-track"),
    accessPhase: $("access-phase"),
    accessHex: $("access-hex"),
    accessDec: $("access-dec"),
    accessBin: $("access-bin"),
    outcome: $("outcome"),
    outcomeLabel: $("outcome-label"),
    outcomeGlyph: $("outcome-glyph"),
    outcomeText: $("outcome-text"),
    bitAnatomy: $("bit-anatomy"),
    footIndexPill: $("foot-index-pill"),
    accessFootNote: $("access-foot-note"),
    stateCaption: $("state-caption"),
    cacheGrid: $("cache-grid"),
    metricProgress: $("metric-progress"),
    metricTotal: $("metric-total"),
    progressTrack: $("progress-track"),
    progressFill: $("progress-fill"),
    metricHits: $("metric-hits"),
    metricMisses: $("metric-misses"),
    metricRate: $("metric-rate"),
    rateFill: $("rate-fill"),
    metricAmat: $("metric-amat"),
    missPenalty: $("miss-penalty"),
    historyBody: $("history-body"),
    historyWrap: $("history-wrap")
  };

  const state = {
    config: Object.assign({}, Core.DEFAULT_CONFIG),
    mappingMode: "set",
    setWays: 2,
    traceText: "",
    traceAddresses: [],
    sim: null,
    step: 0,
    activePreset: null,
    missPenalty: 50,
    timerId: null,
    traceDirty: false,
    autoIntervalMs: 900
  };

  const MAX_BLOCK_COUNT = Math.max.apply(null, Core.OPTIONS.capacityBytes) / Math.min.apply(null, Core.OPTIONS.blockSize);
  const SET_WAY_CANDIDATES = Core.getSetAssociativeWays(MAX_BLOCK_COUNT);

  const VALUE_LABELS = {
    capacityBytes: { 32: "32 B", 64: "64 B", 128: "128 B" },
    blockSize: { 4: "4 B", 8: "8 B", 16: "16 B", 32: "32 B" },
    mappingMode: { direct: "直接映射", full: "全相联映射", set: "组相联映射" },
    setWays: { 2: "2 路", 4: "4 路", 8: "8 路", 16: "16 路" },
    replacement: { lru: "LRU", fifo: "FIFO" }
  };

  const DIRECT_NOTE = "直接映射每组只有 1 路：此时 LRU 与 FIFO 的结果相同。";

  function optionTitle(key, value) {
    const numberValue = Number(value);
    if (key === "capacityBytes") { return "Cache 数据容量 " + numberValue + " B"; }
    if (key === "blockSize") { return "块大小 " + numberValue + " B"; }
    if (key === "mappingMode") {
      if (value === "direct") { return "直接映射：每组 1 路"; }
      if (value === "full") { return "全相联映射：整个 Cache 只有 1 组，路数等于 Cache 总块数"; }
      return "组相联映射：多组，每组 2 路或更多";
    }
    if (key === "setWays") { return "组相联映射：每组 " + numberValue + " 路"; }
    if (value === "lru") { return "LRU：最近最少使用（命中会刷新顺序）"; }
    return "FIFO：先进先出（只看进入顺序）";
  }

  function blockCountFor(config) {
    return config.capacityBytes / config.blockSize;
  }

  function chooseSetWays(blockCount, preferred) {
    const valid = Core.getSetAssociativeWays(blockCount);
    if (!valid.length) { return null; }
    if (valid.indexOf(preferred) !== -1) { return preferred; }
    const notGreater = valid.filter(function (ways) { return ways <= preferred; });
    return notGreater.length ? notGreater[notGreater.length - 1] : valid[valid.length - 1];
  }

  /* ---------- 配置控件 ---------- */

  function buildConfigControls() {
    const groups = document.querySelectorAll(".seg[data-key]");
    groups.forEach(function (group) {
      const key = group.dataset.key;
      let values;
      if (key === "mappingMode") { values = Core.OPTIONS.mapping; }
      else if (key === "setWays") { values = SET_WAY_CANDIDATES; }
      else { values = Core.OPTIONS[key]; }
      values.forEach(function (value) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "seg__btn";
        button.dataset.value = String(value);
        button.setAttribute("role", "radio");
        button.setAttribute("aria-checked", "false");
        button.tabIndex = -1;
        button.textContent = VALUE_LABELS[key][value];
        button.title = optionTitle(key, value);
        group.appendChild(button);
      });
    });
  }

  function syncConfigControls() {
    const blockCount = blockCountFor(state.config);
    const validWays = Core.getSetAssociativeWays(blockCount);
    if (els.setWaysField) {
      els.setWaysField.hidden = validWays.length === 0;
      els.setWaysField.classList.toggle("is-inactive", state.mappingMode !== "set");
    }
    document.querySelectorAll(".seg[data-key]").forEach(function (group) {
      const key = group.dataset.key;
      group.querySelectorAll(".seg__btn").forEach(function (button) {
        const rawValue = button.dataset.value;
        let value = rawValue;
        if (key === "capacityBytes" || key === "blockSize" || key === "setWays") { value = Number(rawValue); }
        button.hidden = false;
        let disabled = false;
        let active = false;
        let unavailable = "";
        if (key === "mappingMode") {
          active = state.mappingMode === value;
          disabled = value === "set" && validWays.length === 0;
          if (disabled) { unavailable = "（当前块数不足 4，无法组成多路组相联）"; }
        } else if (key === "setWays") {
          active = state.mappingMode === "set" && state.setWays === value;
          const fits = validWays.indexOf(value) !== -1;
          disabled = state.mappingMode !== "set" || !fits;
          button.hidden = !fits;
          if (state.mappingMode !== "set") { unavailable = "（先选择组相联映射）"; }
          else if (!fits) { unavailable = "（当前容量与块大小下不可用）"; }
        } else if (key === "replacement") {
          active = state.config.replacement === value;
        } else {
          active = state.config[key] === value;
        }
        button.disabled = disabled;
        button.setAttribute("aria-checked", active ? "true" : "false");
        button.tabIndex = active && !disabled && !button.hidden ? 0 : -1;
        button.title = optionTitle(key, value) + unavailable;
      });
    });
  }

  function setConfigNotice(message) {
    if (message) {
      els.configNotice.textContent = message;
      els.configNotice.hidden = false;
    } else {
      els.configNotice.textContent = "";
      els.configNotice.hidden = true;
    }
  }

  function renderLayout() {
    const layout = state.sim.layout;
    const plus = `<span class="layout-bar__plus">+</span>`;
    els.layoutFormula.innerHTML = `<span>${layout.addressBits} 位地址 =</span>` +
      `<span class="bit-pill bit-pill--tag">Tag ${layout.tagBits} 位</span>` + plus +
      `<span class="bit-pill bit-pill--index">Index ${layout.indexBits} 位</span>` + plus +
      `<span class="bit-pill bit-pill--offset">Offset ${layout.offsetBits} 位</span>`;
    const modeName = state.mappingMode === "direct" ? "直接映射" : state.mappingMode === "full" ? "全相联映射" : `组相联映射 · ${layout.associativity} 路`;
    els.layoutCounts.innerHTML = `<span class="layout-mode-name">${modeName}</span> · <strong>${layout.blockCount}</strong> 块 = <strong>${layout.setCount}</strong> 组 × <strong>${layout.associativity}</strong> 路 · 每块 <strong>${layout.blockSize} B</strong>`;
  }

  function commitConfig(nextConfig, nextMappingMode, nextSetWays, notice) {
    const check = Core.deriveLayout(nextConfig);
    if (!check.ok) { setConfigNotice(check.error); return false; }
    const result = Core.simulate(nextConfig, state.traceAddresses);
    if (!result.ok) { setConfigNotice(result.error); return false; }
    stopAuto();
    state.config = nextConfig;
    state.mappingMode = nextMappingMode;
    state.setWays = nextSetWays;
    state.sim = result;
    state.step = 0;
    setConfigNotice(notice);
    renderAll();
    return true;
  }

  function setConfigValue(key, value) {
    if (key === "capacityBytes" || key === "blockSize") {
      if (Core.OPTIONS[key].indexOf(value) === -1 || state.config[key] === value) { return; }
      const next = Object.assign({}, state.config);
      next[key] = value;
      const blockCount = blockCountFor(next);
      let mappingMode = state.mappingMode;
      let setWays = state.setWays;
      let notice = "";
      if (mappingMode === "direct") {
        next.associativity = 1;
        notice = DIRECT_NOTE;
      } else if (mappingMode === "full") {
        next.associativity = blockCount;
      } else {
        const valid = Core.getSetAssociativeWays(blockCount);
        if (!valid.length) {
          mappingMode = "direct";
          next.associativity = 1;
          notice = `当前容量与块大小只有 ${blockCount} 个块，无法组成多路组相联，已切换为直接映射。`;
        } else {
          const chosen = chooseSetWays(blockCount, setWays);
          if (chosen !== setWays) {
            notice = `当前容量与块大小无法保持 ${setWays} 路组相联，已调整为 ${chosen} 路组相联。`;
          }
          setWays = chosen;
          next.associativity = chosen;
        }
      }
      if (mappingMode === "direct" && notice.indexOf("直接映射") === -1) {
        notice = notice ? notice + " " + DIRECT_NOTE : DIRECT_NOTE;
      }
      commitConfig(next, mappingMode, setWays, notice);
      return;
    }
    if (key === "replacement") {
      if (state.config.replacement === value) { return; }
      const next = Object.assign({}, state.config, { replacement: value });
      commitConfig(next, state.mappingMode, state.setWays, state.mappingMode === "direct" ? DIRECT_NOTE : "");
      return;
    }
    if (key === "mappingMode") {
      if (state.mappingMode === value || Core.OPTIONS.mapping.indexOf(value) === -1) { return; }
      const next = Object.assign({}, state.config);
      const blockCount = blockCountFor(next);
      let setWays = state.setWays;
      let notice = "";
      if (value === "direct") {
        next.associativity = 1;
        notice = DIRECT_NOTE;
      } else if (value === "full") {
        next.associativity = blockCount;
        notice = blockCount === 1
          ? "当前只有 1 个块：全相联映射与直接映射的结果相同。"
          : "全相联映射只有 1 个组（Index 0 位）：所有块都在同一组内替换。";
      } else if (value === "set") {
        const valid = Core.getSetAssociativeWays(blockCount);
        if (!valid.length) {
          setConfigNotice(`当前只有 ${blockCount} 个块，无法组成多路组相联（至少需要 4 个块）。`);
          return;
        }
        const chosen = chooseSetWays(blockCount, setWays);
        if (chosen !== setWays) {
          notice = `当前块数下组相联可选 ${valid.map(function (ways) { return ways + " 路"; }).join("、")}；已选择 ${chosen} 路。`;
        }
        setWays = chosen;
        next.associativity = chosen;
      }
      commitConfig(next, value, setWays, notice);
      return;
    }
    if (key === "setWays") {
      if (state.mappingMode !== "set" || state.setWays === value) { return; }
      const valid = Core.getSetAssociativeWays(blockCountFor(state.config));
      if (valid.indexOf(value) === -1) { return; }
      const next = Object.assign({}, state.config, { associativity: value });
      commitConfig(next, "set", value, "");
    }
  }

  /* ---------- 访问序列 ---------- */

  function buildPresets() {
    Core.PRESETS.forEach(function (preset) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "preset";
      button.dataset.preset = preset.id;
      button.setAttribute("aria-pressed", "false");
      button.textContent = preset.name;
      button.title = preset.hint;
      button.setAttribute("aria-label", preset.name + "：" + preset.hint);
      els.presets.appendChild(button);
    });
  }

  function clearTraceError() {
    els.traceError.hidden = true;
    els.traceError.textContent = "";
    els.traceInput.removeAttribute("aria-invalid");
  }

  function showTraceError(message) {
    els.traceError.textContent = message;
    els.traceError.hidden = false;
    els.traceInput.setAttribute("aria-invalid", "true");
  }

  function syncTraceUI() {
    const count = state.traceAddresses.length;
    if (state.traceDirty) {
      els.traceCount.textContent = "有未应用的修改";
      els.traceDot.classList.add("is-dirty");
      els.traceStatus.textContent = `序列有修改，尚未应用；下方仍是上次应用的 ${count} 个地址。`;
      return;
    }
    els.traceCount.textContent = count + " 个地址";
    els.traceDot.classList.remove("is-dirty");
    const min = Math.min.apply(null, state.traceAddresses);
    const max = Math.max.apply(null, state.traceAddresses);
    els.traceStatus.textContent = `已应用 · ${count} 次访问 · 地址范围 ${formatHex(min)}–${formatHex(max)}`;
  }

  function syncPresetUI() {
    els.presets.querySelectorAll(".preset").forEach(function (button) {
      const active = !state.traceDirty && state.activePreset === button.dataset.preset;
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    if (state.traceDirty) {
      els.presetHint.textContent = "序列有未应用的修改。点击“应用并重置”后生效。";
      return;
    }
    if (state.activePreset) {
      const preset = Core.PRESETS.find(function (item) { return item.id === state.activePreset; });
      if (preset) { els.presetHint.textContent = preset.hint; return; }
    }
    els.presetHint.textContent = "自定义序列：按当前参数逐步执行，结果见下方。";
  }

  function loadPreset(id) {
    const preset = Core.PRESETS.find(function (item) { return item.id === id; });
    if (!preset) { return; }
    els.traceInput.value = preset.traceText;
    const parsed = Core.parseTrace(preset.traceText);
    if (!parsed.ok) { showTraceError(parsed.error); return; }
    const result = Core.simulate(state.config, parsed.addresses);
    if (!result.ok) { showTraceError(result.error); return; }
    stopAuto();
    state.traceText = preset.traceText;
    state.traceAddresses = parsed.addresses.slice();
    state.sim = result;
    state.step = 0;
    state.activePreset = preset.id;
    state.traceDirty = false;
    clearTraceError();
    renderAll();
  }

  function applyTraceFromInput() {
    const value = els.traceInput.value;
    const parsed = Core.parseTrace(value);
    if (!parsed.ok) { showTraceError(parsed.error); syncTraceUI(); syncPresetUI(); return; }
    const result = Core.simulate(state.config, parsed.addresses);
    if (!result.ok) { showTraceError(result.error); syncTraceUI(); syncPresetUI(); return; }
    stopAuto();
    state.traceText = value;
    state.traceAddresses = parsed.addresses.slice();
    state.sim = result;
    state.step = 0;
    state.traceDirty = false;
    const preset = Core.PRESETS.find(function (item) { return item.traceText === value.trim(); });
    state.activePreset = preset ? preset.id : null;
    clearTraceError();
    renderAll();
  }

  function handleTraceInput() {
    state.traceDirty = els.traceInput.value !== state.traceText;
    clearTraceError();
    syncTraceUI();
    syncPresetUI();
  }

  /* ---------- 播放控制 ---------- */

  function stopAuto() {
    if (state.timerId !== null) {
      window.clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function tickAuto() {
    const total = state.sim.steps.length;
    if (state.step >= total) { stopAuto(); renderAll(); return; }
    state.step += 1;
    if (state.step >= total) { stopAuto(); }
    renderAll();
  }

  function toggleAuto() {
    if (state.timerId !== null) {
      stopAuto();
      renderAll();
      return;
    }
    if (state.step >= state.sim.steps.length) { state.step = 0; }
    state.timerId = window.setInterval(tickAuto, state.autoIntervalMs);
    renderAll();
  }

  function renderTransport() {
    const total = state.sim.steps.length;
    const playing = state.timerId !== null;
    els.stepCounter.textContent = pad(state.step, 2) + " / " + pad(total, 2);
    els.stepCounter.setAttribute("aria-label", `当前第 ${state.step} 步，共 ${total} 步`);
    els.btnPrev.disabled = state.step <= 0;
    els.btnNext.disabled = state.step >= total;
    els.btnReset.disabled = state.step === 0 && !playing;
    if (playing) {
      els.btnAuto.textContent = "⏸ 暂停";
      els.btnAuto.setAttribute("aria-pressed", "true");
      els.btnAuto.title = "暂停自动播放";
    } else if (state.step >= total) {
      els.btnAuto.textContent = "↻ 重播";
      els.btnAuto.setAttribute("aria-pressed", "false");
      els.btnAuto.title = "从头重播整段序列";
    } else {
      els.btnAuto.textContent = "▶ 自动";
      els.btnAuto.setAttribute("aria-pressed", "false");
      els.btnAuto.title = "约每 0.9 秒执行一步";
    }
  }

  function renderStepTrack() {
    const fragment = document.createDocumentFragment();
    state.sim.steps.forEach(function (stepData, index) {
      const number = index + 1;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "step-dot " + (stepData.hit ? "is-hit" : "is-miss");
      if (number === state.step) { button.classList.add("is-current"); }
      if (number > state.step) { button.classList.add("is-future"); }
      button.dataset.step = String(number);
      button.textContent = String(number);
      button.title = `第 ${number} 步 · ${formatHex(stepData.address)} · ${stepData.hit ? "命中" : "缺失"}`;
      button.setAttribute("aria-label", `第 ${number} 步，${formatHex(stepData.address)}，${stepData.hit ? "命中" : "缺失"}，点击跳转`);
      if (number === state.step) { button.setAttribute("aria-current", "step"); }
      fragment.appendChild(button);
    });
    els.stepTrack.replaceChildren(fragment);
  }

  function goToStep(target) {
    stopAuto();
    const total = state.sim.steps.length;
    state.step = Math.max(0, Math.min(total, target));
    renderAll();
  }

  function goNext() {
    stopAuto();
    if (state.step < state.sim.steps.length) { state.step += 1; }
    renderAll();
  }

  function goPrev() {
    stopAuto();
    if (state.step > 0) { state.step -= 1; }
    renderAll();
  }

  /* ---------- 当前访问 ---------- */

  function renderAccess() {
    const sim = state.sim;
    const layout = sim.layout;
    const total = sim.steps.length;
    const preview = state.step === 0;
    const stepData = preview ? sim.steps[0] : sim.steps[state.step - 1];
    const address = stepData.address;

    els.accessPhase.textContent = preview ? `即将访问 · 第 1 / ${total} 次` : `第 ${state.step} / ${total} 次访问`;
    els.accessHex.textContent = formatHex(address);
    els.accessDec.textContent = "= " + address;
    const bitString = binary(address, layout.addressBits);
    els.accessBin.textContent = bitString.replace(/(.{4})(?=.)/g, "$1 ") + "₂";

    let tone = "idle";
    let label = "准备就绪";
    let glyph = "·";
    let text = "";
    if (preview) {
      text = `点击“下一步”，执行第 <strong>1</strong> 次访问：地址 <strong class="mono">${formatHex(address)}</strong>。`;
    } else if (stepData.hit) {
      tone = "hit"; label = "HIT · 命中"; glyph = "✓";
      let tail = " FIFO 命中不改变进入顺序。";
      if (state.mappingMode === "direct") { tail = " 直接映射每组只有 1 路，命中不改变映射状态。"; }
      else if (layout.associativity === 1) { tail = " 当前只有 1 路，命中不改变映射状态。"; }
      else if (layout.replacement === "lru") { tail = " LRU 已把该路移到最近使用端。"; }
      text = `Index = <strong>${stepData.index}</strong> → 第 ${stepData.index} 组；Tag <strong class="mono">${binary(stepData.tag, layout.tagBits)}</strong> 与 <strong>W${stepData.way}</strong> 的标记相同，命中。${tail}`;
    } else if (stepData.evictedTag === null) {
      tone = "miss"; label = "MISS · 缺失 · 载入"; glyph = "↓";
      text = `Index = <strong>${stepData.index}</strong> → 第 ${stepData.index} 组；Tag <strong class="mono">${binary(stepData.tag, layout.tagBits)}</strong> 不在组内，<strong>W${stepData.way}</strong> 空闲，载入块 <strong class="mono">${formatRange(stepData.blockStart, stepData.blockEnd)}</strong>。`;
    } else {
      tone = "miss"; label = "MISS · 缺失 · 替换"; glyph = "↻";
      const policyText = layout.replacement === "lru" ? "LRU（最久未使用）" : "FIFO（最早进入）";
      text = `Index = <strong>${stepData.index}</strong> → 第 ${stepData.index} 组；Tag <strong class="mono">${binary(stepData.tag, layout.tagBits)}</strong> 不在组内。组已满，按 ${policyText} 淘汰 W${stepData.evictedWay}（Tag <strong class="mono">${binary(stepData.evictedTag, layout.tagBits)}</strong>，块 <span class="mono">${formatRange(stepData.evictedStart, stepData.evictedEnd)}</span>），在 W${stepData.way} 载入 <strong class="mono">${formatRange(stepData.blockStart, stepData.blockEnd)}</strong>。`;
    }
    els.outcome.dataset.tone = tone;
    els.outcomeLabel.textContent = label;
    els.outcomeGlyph.textContent = glyph;
    els.outcomeText.innerHTML = text;

    const fieldDefs = [
      { key: "tag", name: "TAG", width: layout.tagBits, value: stepData.tag, role: "比较身份" },
      { key: "index", name: "INDEX", width: layout.indexBits, value: stepData.index, role: "定位组" },
      { key: "offset", name: "OFFSET", width: layout.offsetBits, value: stepData.offset, role: "选字节" }
    ];
    els.bitAnatomy.innerHTML = fieldDefs.filter(function (field) { return field.width > 0; }).map(function (field) {
      const bits = binary(field.value, field.width);
      return `<div class="bit-field bit-field--${field.key}" style="flex-grow:${field.width};flex-basis:0" role="group" aria-label="${field.name}，${field.width} 位，二进制 ${bits}，值 ${field.value}"><div class="bit-field__top"><span>${field.name}</span><span>${field.width} 位</span></div><div class="bit-field__bits">${bits}</div><div class="bit-field__foot"><span>值 <strong>${field.value}</strong></span><span>${field.role}</span></div></div>`;
    }).join("");
    els.footIndexPill.hidden = layout.indexBits === 0;
    els.accessFootNote.textContent = layout.indexBits === 0
      ? "Index 为 0 位：所有地址都在唯一的组，只有 Tag 参与标记比较。"
      : "Offset 改变不会影响命中结果。";
  }

  /* ---------- Cache 状态 ---------- */

  function renderCache() {
    const layout = state.sim.layout;
    const preview = state.step === 0;
    const current = preview ? null : state.sim.steps[state.step - 1];
    const snapshotSets = preview ? state.sim.initialSets : current.setsAfter;
    els.cacheGrid.classList.toggle("is-single", layout.setCount === 1);
    els.cacheGrid.classList.toggle("is-many-ways", layout.associativity >= 8);
    els.stateCaption.textContent = preview ? "冷启动 · 全部为空" : `第 ${pad(state.step, 2)} 步之后`;
    let html = "";
    snapshotSets.forEach(function (cacheSet, setIndex) {
      const valid = cacheSet.order.length;
      const indexText = layout.indexBits > 0 ? "Idx " + binary(setIndex, layout.indexBits) : "唯一组";
      const wayParts = [];
      const ariaParts = [];
      for (let way = 0; way < layout.associativity; way += 1) {
        const tag = cacheSet.ways[way];
        if (tag === null) {
          wayParts.push(`<div class="way is-empty"><span class="way__id">W${way}</span><span class="way__empty">— 空闲路</span></div>`);
          ariaParts.push(`W${way} 空闲`);
          continue;
        }
        const active = current !== null && current.index === setIndex && current.way === way;
        let cls = "";
        let badge = "";
        if (active && current.hit) {
          cls = " is-hit";
          badge = `<span class="way__badge way__badge--hit">命中</span>`;
        } else if (active) {
          cls = " is-loaded";
          badge = `<span class="way__badge way__badge--load">载入</span>`;
        }
        const tagBits = binary(tag, layout.tagBits);
        const start = (tag * layout.setCount + setIndex) * layout.blockSize;
        const end = start + layout.blockSize - 1;
        wayParts.push(`<div class="way${cls}"><span class="way__id">W${way}</span><div class="way__main"><div class="way__line"><span class="way__tag"><span class="way__tag-label">TAG</span><span class="way__tag-bits">${tagBits}</span></span>${badge}</div><div class="way__range">块 ${formatRange(start, end)}</div></div></div>`);
        ariaParts.push(`W${way} Tag ${tagBits} 块 ${formatRange(start, end)}`);
      }
      const queue = cacheSet.order.length ? cacheSet.order.map(function (way) { return "W" + way; }).join(" → ") : "—";
      const queueLabel = layout.replacement === "lru" ? "LRU 旧→新" : "FIFO 旧→新";
      const aria = `第 ${setIndex} 组：` + ariaParts.join("；") + "。";
      html += `<article class="cache-set" aria-label="${aria}"><div class="cache-set__head"><span class="cache-set__name">SET ${setIndex}</span><span class="cache-set__idx">${indexText}</span><span class="cache-set__valid">有效 ${valid} / ${layout.associativity}</span></div><div class="ways">${wayParts.join("")}</div><div class="set-queue"><span>${queueLabel}</span><span class="set-queue__seq">${queue}</span></div></article>`;
    });
    els.cacheGrid.innerHTML = html;
  }

  /* ---------- 指标 ---------- */

  function renderMetrics() {
    const total = state.sim.steps.length;
    const step = state.step;
    const last = step > 0 ? state.sim.steps[step - 1] : null;
    const hits = last ? last.hits : 0;
    const misses = last ? last.misses : 0;
    els.metricProgress.textContent = String(step);
    els.metricTotal.textContent = String(total);
    els.progressFill.style.width = ((step / total) * 100).toFixed(2) + "%";
    els.progressTrack.setAttribute("aria-valuemax", String(total));
    els.progressTrack.setAttribute("aria-valuenow", String(step));
    els.metricHits.textContent = String(hits);
    els.metricMisses.textContent = String(misses);
    if (step === 0) {
      els.metricRate.textContent = "—";
      els.rateFill.style.width = "0%";
      els.metricAmat.textContent = "—";
      return;
    }
    const rate = hits / step;
    els.metricRate.textContent = pct(rate);
    els.rateFill.style.width = (rate * 100).toFixed(2) + "%";
    const m = Core.metrics(step, hits, misses, 1, state.missPenalty);
    els.metricAmat.textContent = m.amat.toFixed(2);
  }

  /* ---------- 访问轨迹表 ---------- */

  function renderHistory() {
    const layout = state.sim.layout;
    const rows = state.sim.steps.map(function (stepData) {
      const current = stepData.step === state.step;
      const future = stepData.step > state.step;
      let action = "";
      let actionClass = "";
      if (stepData.hit) {
        action = `<strong>W${stepData.way}</strong> · 命中`;
        actionClass = " action--hit";
      } else if (stepData.evictedTag === null) {
        action = `载入 <strong>W${stepData.way}</strong>`;
      } else {
        action = `<strong>W${stepData.way}</strong> 替换 Tag ${binary(stepData.evictedTag, layout.tagBits)}`;
      }
      const tag = binary(stepData.tag, layout.tagBits);
      const index = layout.indexBits > 0 ? binary(stepData.index, layout.indexBits) : "—";
      const offset = binary(stepData.offset, layout.offsetBits);
      const classes = (current ? "is-current" : "") + (future ? " is-future" : "");
      return `<tr data-step="${stepData.step}" tabindex="0" class="${classes.trim()}"${current ? ` aria-current="step"` : ""} title="跳到第 ${stepData.step} 步之后"><td class="num">${pad(stepData.step, 2)}</td><td class="addr">${formatHex(stepData.address)}</td><td class="mono">${tag}</td><td class="mono">${index}</td><td class="mono">${offset}</td><td><span class="badge badge--${stepData.hit ? "hit" : "miss"}">${stepData.hit ? "命中" : "缺失"}</span></td><td class="action${actionClass}">${action}</td><td class="rate">${pct(stepData.hits / stepData.step)}</td></tr>`;
    });
    els.historyBody.innerHTML = rows.join("");
    const currentRow = els.historyBody.querySelector("tr.is-current");
    if (currentRow) {
      const wrapRect = els.historyWrap.getBoundingClientRect();
      const rowRect = currentRow.getBoundingClientRect();
      if (rowRect.bottom > wrapRect.bottom) {
        els.historyWrap.scrollTop += rowRect.bottom - wrapRect.bottom + 8;
      } else if (rowRect.top < wrapRect.top + 34) {
        els.historyWrap.scrollTop -= wrapRect.top + 34 - rowRect.top;
      }
    }
  }

  /* ---------- 总渲染 ---------- */

  function renderAll() {
    syncConfigControls();
    renderLayout();
    syncTraceUI();
    syncPresetUI();
    renderTransport();
    renderStepTrack();
    renderAccess();
    renderCache();
    renderMetrics();
    renderHistory();
  }

  /* ---------- 事件 ---------- */

  function handleConfigClick(event) {
    const button = event.target.closest(".seg__btn");
    if (!button || button.disabled) { return; }
    const group = button.closest(".seg");
    const key = group.dataset.key;
    const value = (key === "replacement" || key === "mappingMode") ? button.dataset.value : Number(button.dataset.value);
    setConfigValue(key, value);
  }

  function handleConfigKeydown(event) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "ArrowUp" && event.key !== "ArrowDown") { return; }
    const group = event.target.closest(".seg");
    if (!group) { return; }
    const buttons = Array.from(group.querySelectorAll(".seg__btn:not(:disabled)"));
    const currentIndex = buttons.indexOf(event.target.closest(".seg__btn"));
    if (currentIndex === -1) { return; }
    const delta = (event.key === "ArrowRight" || event.key === "ArrowDown") ? 1 : -1;
    const next = buttons[(currentIndex + delta + buttons.length) % buttons.length];
    event.preventDefault();
    next.focus();
    next.click();
  }

  function handlePresetClick(event) {
    const button = event.target.closest(".preset");
    if (button) { loadPreset(button.dataset.preset); }
  }

  function handleHistoryKeydown(event) {
    if (event.key !== "Enter" && event.key !== " ") { return; }
    const row = event.target.closest("tr[data-step]");
    if (!row) { return; }
    event.preventDefault();
    const target = Number(row.dataset.step);
    goToStep(target);
    const freshRow = els.historyBody.querySelector(`tr[data-step="${target}"]`);
    if (freshRow) { freshRow.focus(); }
  }

  function handlePenaltyInput() {
    const value = Number(els.missPenalty.value);
    if (Number.isFinite(value) && value >= 1 && value <= 500) {
      state.missPenalty = value;
      renderMetrics();
    }
  }

  function handlePenaltyCommit() {
    let value = Number(els.missPenalty.value);
    if (!Number.isFinite(value)) { value = state.missPenalty; }
    value = Math.min(500, Math.max(1, Math.round(value)));
    state.missPenalty = value;
    els.missPenalty.value = String(value);
    renderMetrics();
  }

  function handleGlobalKeydown(event) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) { return; }
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, select, [role=radiogroup], details")) { return; }
    if (event.key === "ArrowRight") { event.preventDefault(); goNext(); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); goPrev(); }
  }

  function bindEvents() {
    els.configControls.addEventListener("click", handleConfigClick);
    els.configControls.addEventListener("keydown", handleConfigKeydown);
    els.presets.addEventListener("click", handlePresetClick);
    els.traceInput.addEventListener("input", handleTraceInput);
    els.traceInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        applyTraceFromInput();
      }
    });
    els.applyTrace.addEventListener("click", applyTraceFromInput);
    els.btnNext.addEventListener("click", goNext);
    els.btnPrev.addEventListener("click", goPrev);
    els.btnReset.addEventListener("click", function () { goToStep(0); });
    els.btnAuto.addEventListener("click", toggleAuto);
    els.stepTrack.addEventListener("click", function (event) {
      const button = event.target.closest("button[data-step]");
      if (button) { goToStep(Number(button.dataset.step)); }
    });
    els.historyBody.addEventListener("click", function (event) {
      const row = event.target.closest("tr[data-step]");
      if (row) { goToStep(Number(row.dataset.step)); }
    });
    els.historyBody.addEventListener("keydown", handleHistoryKeydown);
    els.missPenalty.addEventListener("input", handlePenaltyInput);
    els.missPenalty.addEventListener("change", handlePenaltyCommit);
    document.addEventListener("keydown", handleGlobalKeydown);
  }

  function init() {
    buildConfigControls();
    buildPresets();
    bindEvents();
    els.missPenalty.value = String(state.missPenalty);
    const initialPreset = Core.PRESETS.find(function (item) { return item.id === Core.DEFAULT_PRESET_ID; }) || Core.PRESETS[0];
    loadPreset(initialPreset.id);
  }

  init();
})();
