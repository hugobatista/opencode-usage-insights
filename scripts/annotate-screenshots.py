#!/usr/bin/env python3
"""Add numbered callouts and a legend to the Desktop screenshots.

    python3 scripts/annotate-screenshots.py

Reads the raw captures in docs/images and writes *-annotated.png next to them.
The raw files stay untouched; the README and the docs use the annotated copies.
The Session insights capture also gets the compact Go block the real panel renders when the
allowance is on. Coordinates match the current 1168x768 Desktop captures; adjust
them if a screenshot is recaptured. Requires Pillow (python3 -m pip install pillow).
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
IMAGES = ROOT / "docs" / "images"

BG = "#101215"
STRIP = "#171b22"
BORDER = "#2a2f3a"
TEXT = "#d7dae0"
MUTED = "#8b93a1"
ACCENT = "#61afef"
MONEY = "#e5c07b"

FONT = "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf"
FONT_BOLD = "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans-Bold.ttf"
MONO = "/usr/share/fonts/adobe-source-code-pro-fonts/SourceCodePro-Medium.otf"

STRIP_HEIGHT = 54


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT_BOLD if bold else FONT, size)


def annotate(source: str, target: str, callouts, legend, legend_font_size: int = 13, legend_gap: int = 30) -> None:
    image = Image.open(IMAGES / source).convert("RGBA")
    width, height = image.size
    canvas = Image.new("RGBA", (width, height + STRIP_HEIGHT), BG)
    canvas.paste(image, (0, 0))
    draw = ImageDraw.Draw(canvas)

    # Legend strip.
    draw.rectangle((0, height, width, height + STRIP_HEIGHT), fill=STRIP)
    draw.line((0, height, width, height), fill=BORDER, width=1)

    for item in callouts:
        rect = item.get("rect")
        if rect is not None:
            x0, y0, x1, y1 = rect
            draw.rounded_rectangle(
                (x0, y0, x1, y1), radius=5, outline=item["color"], width=2
            )
        marker_x, marker_y = item["marker"]
        line_end = item["line_end"]
        draw.line(
            (marker_x, marker_y, line_end[0], line_end[1]),
            fill=item["color"],
            width=2,
        )
        radius = 9
        draw.ellipse(
            (
                marker_x - radius,
                marker_y - radius,
                marker_x + radius,
                marker_y + radius,
            ),
            fill=item["color"],
        )
        number_font = font(12, bold=True)
        label = str(item["number"])
        box = draw.textbbox((0, 0), label, font=number_font)
        draw.text(
            (
                marker_x - (box[2] - box[0]) / 2,
                marker_y - (box[3] - box[1]) / 2 - 1,
            ),
            label,
            font=number_font,
            fill=BG,
        )

    # Legend items, centred on the strip.
    legend_font = font(legend_font_size)
    item_widths = []
    for item in legend:
        text = item["text"]
        box = draw.textbbox((0, 0), text, font=legend_font)
        item_widths.append(22 + 8 + (box[2] - box[0]))
    gap = legend_gap
    total = sum(item_widths) + gap * (len(legend) - 1)
    x = (width - total) / 2
    y = height + STRIP_HEIGHT / 2
    for item, item_width in zip(legend, item_widths):
        radius = 8
        draw.ellipse(
            (x, y - radius, x + radius * 2, y + radius),
            fill=item["color"],
        )
        number_font = font(11, bold=True)
        label = str(item["number"])
        box = draw.textbbox((0, 0), label, font=number_font)
        draw.text(
            (x + radius - (box[2] - box[0]) / 2, y - (box[3] - box[1]) / 2 - 1),
            label,
            font=number_font,
            fill=BG,
        )
        draw.text(
            (x + 22 + 8, y - 8),
            item["text"],
            font=legend_font,
            fill=TEXT,
        )
        x += item_width + gap

    canvas.save(IMAGES / target)


def with_go_block(source: str = "desktop-turns.png", target: str = "desktop-turns-go.png") -> None:
    """Insert the compact Go block the real Session insights panel renders above the summary.

    The demo capture predates the allowance fixture, so the block is rendered in
    the same mono font and theme, and the session content moves down by its
    height. The raw capture stays untouched.
    """
    image = Image.open(IMAGES / source).convert("RGBA")
    shift = 86
    body = image.crop((620, 138, 1140, 410))
    draw = ImageDraw.Draw(image)
    draw.rectangle((620, 138, 1140, 138 + shift), fill=BG)
    image.paste(body, (620, 138 + shift))

    draw = ImageDraw.Draw(image)
    mono = ImageFont.truetype(MONO, 13)
    block = [
        ("OpenCode Go", ACCENT),
        ("5h 2% · week 9% · month 40%", TEXT),
        ("forecast ~75% at reset", MUTED),
        ("renews 17 Dec 12:25", MUTED),
    ]
    for index, (text, color) in enumerate(block):
        draw.text((637, 144 + index * 18), text, font=mono, fill=color)
    draw.line((637, 216, 1128, 216), fill=BORDER, width=1)
    image.save(IMAGES / target)


annotate(
    "desktop-overview.png",
    "desktop-overview-annotated.png",
    [
        {
            "number": 1,
            "rect": (527, 85, 596, 113),
            "marker": (511, 99),
            "line_end": (527, 99),
            "color": MONEY,
        },
        {
            "number": 2,
            "rect": (631, 104, 735, 132),
            "marker": (749, 118),
            "line_end": (735, 118),
            "color": ACCENT,
        },
        {
            "number": 3,
            "rect": (631, 369, 729, 390),
            "marker": (743, 380),
            "line_end": (729, 380),
            "color": ACCENT,
        },
        {
            "number": 4,
            "rect": (630, 516, 736, 535),
            "marker": (750, 526),
            "line_end": (736, 526),
            "color": ACCENT,
        },
    ],
    [
        {"number": 1, "text": "Session spend", "color": MONEY},
        {"number": 2, "text": "Usage insights panel", "color": ACCENT},
        {"number": 3, "text": "Session totals", "color": ACCENT},
        {"number": 4, "text": "Data coverage", "color": ACCENT},
    ],
)

with_go_block()

annotate(
    "desktop-turns-go.png",
    "desktop-turns-go-annotated.png",
    [
        {
            "number": 1,
            "marker": (829, 186),
            "line_end": (815, 186),
            "color": MONEY,
        },
        {
            "number": 2,
            "marker": (813, 204),
            "line_end": (799, 204),
            "color": MONEY,
        },
        {
            "number": 3,
            "rect": (645, 277, 888, 319),
            "marker": (902, 298),
            "line_end": (888, 298),
            "color": ACCENT,
        },
        {
            "number": 4,
            "rect": (630, 331, 881, 406),
            "marker": (895, 345),
            "line_end": (881, 345),
            "color": ACCENT,
        },
    ],
    [
        {"number": 1, "text": "Go forecast", "color": MONEY},
        {"number": 2, "text": "Renewal date", "color": MONEY},
        {"number": 3, "text": "Request TPS, TTFT and spend", "color": ACCENT},
        {
            "number": 4,
            "text": "Turn: tokens, hit, TPS, TTFT, cost",
            "color": ACCENT,
        },
    ],
)

(IMAGES / "desktop-turns-go.png").unlink()

print("wrote desktop-overview-annotated.png and desktop-turns-go-annotated.png")
