#!/usr/bin/env python3
"""Add numbered callouts and a legend to the Desktop screenshots.

    python3 scripts/annotate-screenshots.py

Reads the raw captures in docs/images and writes *-annotated.png next to them.
The raw files stay untouched; the README and the docs use the annotated copies.
Coordinates match the current 1168x768 Desktop captures and the sidebar; adjust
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
ACCENT = "#61afef"
MONEY = "#e5c07b"

FONT = "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf"
FONT_BOLD = "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans-Bold.ttf"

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
        x0, y0, x1, y1 = item["rect"]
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
        {"number": 1, "text": "Turn / session spend", "color": MONEY},
        {"number": 2, "text": "Usage insights panel", "color": ACCENT},
        {"number": 3, "text": "Session totals", "color": ACCENT},
        {"number": 4, "text": "Data coverage", "color": ACCENT},
    ],
)

annotate(
    "desktop-turns.png",
    "desktop-turns-annotated.png",
    [
        {
            "number": 1,
            "rect": (631, 138, 693, 158),
            "marker": (707, 150),
            "line_end": (693, 150),
            "color": ACCENT,
        },
        {
            "number": 2,
            "rect": (645, 191, 888, 233),
            "marker": (902, 212),
            "line_end": (888, 212),
            "color": ACCENT,
        },
        {
            "number": 3,
            "rect": (630, 245, 881, 320),
            "marker": (895, 259),
            "line_end": (881, 259),
            "color": ACCENT,
        },
    ],
    [
        {"number": 1, "text": "Session summary", "color": ACCENT},
        {"number": 2, "text": "Request TPS, TTFT and spend", "color": ACCENT},
        {
            "number": 3,
            "text": "Turn: tokens, hit, TPS, TTFT, cost",
            "color": ACCENT,
        },
    ],
)

annotate(
    "sidebar.png",
    "sidebar-annotated.png",
    [
        {
            "number": 1,
            "rect": (47, 112, 450, 148),
            "marker": (464, 130),
            "line_end": (450, 130),
            "color": MONEY,
        },
        {
            "number": 2,
            "rect": (49, 153, 397, 188),
            "marker": (411, 171),
            "line_end": (397, 171),
            "color": MONEY,
        },
        {
            "number": 3,
            "rect": (83, 271, 666, 434),
            "marker": (678, 280),
            "line_end": (666, 280),
            "color": ACCENT,
        },
        {
            "number": 4,
            "rect": (83, 631, 613, 674),
            "marker": (627, 652),
            "line_end": (613, 652),
            "color": ACCENT,
        },
    ],
    [
        {"number": 1, "text": "Go forecast", "color": MONEY},
        {"number": 2, "text": "Renewal date", "color": MONEY},
        {"number": 3, "text": "Session rtps + TTFT", "color": ACCENT},
        {"number": 4, "text": "Turn tps + TTFT + cost", "color": ACCENT},
    ],
    legend_font_size=11,
    legend_gap=16,
)

print("wrote desktop-overview-annotated.png, desktop-turns-annotated.png and sidebar-annotated.png")
