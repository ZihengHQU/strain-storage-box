"""把「菌藏 · 菌株保种盒」打包成 Windows 免安装单文件 exe。

用法（在项目根目录）：
    pip install pyinstaller pillow
    python build_exe.py

产物：dist/菌藏.exe
双击即可运行：自动启动本地服务、自动打开浏览器，数据保存在 exe 同级的 data 文件夹。
"""

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ICON_PATH = ROOT / "public" / "favicon.ico"
EXE_NAME = "菌藏"


def make_icon() -> None:
    """按 public/favicon.svg 的样式绘制多尺寸 ico（仅生成 exe 图标时需要 Pillow）。"""
    from PIL import Image, ImageDraw

    n = 1024
    scale = n / 64.0
    start = (0x1B, 0xAA, 0xB5)
    end = (0x0A, 0x5C, 0x68)

    # 对角线渐变背景
    gradient = Image.new("RGBA", (n, n))
    px = gradient.load()
    for y in range(n):
        ty = y / (n - 1)
        for x in range(n):
            t = (x / (n - 1) + ty) / 2.0
            px[x, y] = (
                round(start[0] + (end[0] - start[0]) * t),
                round(start[1] + (end[1] - start[1]) * t),
                round(start[2] + (end[2] - start[2]) * t),
                255,
            )

    # 圆角矩形蒙版
    mask = Image.new("L", (n, n), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, n - 1, n - 1], radius=round(18 * scale), fill=255
    )
    canvas = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    canvas.paste(gradient, (0, 0), mask)

    blocks = [
        (11, 11, 0.96, (255, 255, 255)),
        (27, 11, 0.55, (255, 255, 255)),
        (43, 11, 0.30, (255, 255, 255)),
        (11, 27, 0.55, (255, 255, 255)),
        (27, 27, None, (0xFF, 0xD3, 0x7D)),
        (43, 27, 0.55, (255, 255, 255)),
        (11, 43, 0.30, (255, 255, 255)),
        (27, 43, 0.55, (255, 255, 255)),
        (43, 43, 0.96, (255, 255, 255)),
    ]
    for bx, by, opacity, color in blocks:
        layer = Image.new("RGBA", (n, n), (0, 0, 0, 0))
        ImageDraw.Draw(layer).rounded_rectangle(
            [
                round(bx * scale),
                round(by * scale),
                round((bx + 10) * scale),
                round((by + 10) * scale),
            ],
            radius=round(3 * scale),
            fill=(*color, 255 if opacity is None else round(255 * opacity)),
        )
        canvas = Image.alpha_composite(canvas, layer)

    base = canvas.resize((256, 256), Image.LANCZOS)
    ICON_PATH.parent.mkdir(parents=True, exist_ok=True)
    base.save(
        ICON_PATH,
        format="ICO",
        sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)],
    )
    print(f"已生成图标：{ICON_PATH}")


def main() -> None:
    if not ICON_PATH.exists():
        make_icon()

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--console",
        "--name",
        EXE_NAME,
        "--icon",
        str(ICON_PATH),
        "--add-data",
        f"{ROOT / 'public'}{os.pathsep}public",
        "--distpath",
        str(ROOT / "dist"),
        "--workpath",
        str(ROOT / "build"),
        "--specpath",
        str(ROOT / "build"),
        "--exclude-module",
        "tkinter",
        str(ROOT / "app.py"),
    ]
    print("执行：", " ".join(cmd))
    subprocess.run(cmd, check=True, cwd=str(ROOT))
    exe_path = ROOT / "dist" / f"{EXE_NAME}.exe"
    size_mb = exe_path.stat().st_size / (1024 * 1024)
    print(f"打包完成：{exe_path}（{size_mb:.1f} MB）")


if __name__ == "__main__":
    main()