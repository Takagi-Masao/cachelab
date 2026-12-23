"""把拆分源码内联为一个可双击运行的 index.html（仅标准库）。"""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / "src" / "index.template.html"
CORE = ROOT / "src" / "cache-core.js"
UI = ROOT / "src" / "cache-ui.js"
OUT = ROOT / "index.html"


def main() -> int:
    template = TEMPLATE.read_text(encoding="utf-8")
    core = CORE.read_text(encoding="utf-8").rstrip()
    ui = UI.read_text(encoding="utf-8").rstrip()
    for name, source in (("core", core), ("ui", ui)):
        if "</script" in source.lower():
            raise SystemExit(f"{name} 源码中出现 </script，无法安全内联")
    if template.count("@@CACHE_CORE@@") != 1 or template.count("@@CACHE_UI@@") != 1:
        raise SystemExit("模板中的内联标记不唯一")
    html = template.replace("@@CACHE_CORE@@", core).replace("@@CACHE_UI@@", ui)
    # 固定 LF，保证 Windows / Linux 构建结果逐字节一致
    OUT.write_bytes(html.encode("utf-8"))
    print(f"built {OUT.name}: {len(html):,} chars (core {len(core):,} + ui {len(ui):,})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
