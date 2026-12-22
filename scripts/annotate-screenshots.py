#!/usr/bin/env python3
"""Add numbered callouts and a legend to the Desktop screenshots.

    python3 scripts/annotate-screenshots.py

Reads the raw captures in docs/images and writes *-annotated.png next to them.
The raw files stay untouched; the README and the docs use the annotated copies.
Coordinates match the current 945x1407 OpenCode Web captures; adjust them if a
screenshot is recaptured. Requires Pillow (python3 -m pip install pillow).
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


annotate(
    "desktop-overview.png",
    "desktop-overview-annotated.png",
    [
        {
            "number": 1,
            "rect": (388, 88, 538, 132),
            "marker": (551, 110),
            "line_end": (538, 110),
            "color": ACCENT,
        },
        {
            "number": 2,
            "rect": (6, 246, 939, 736),
            "marker": (24, 751),
            "line_end": (24, 736),
            "color": MONEY,
        },
        {
            "number": 3,
            "rect": (6, 760, 939, 996),
            "marker": (24, 1011),
            "line_end": (24, 996),
            "color": ACCENT,
        },
        {
            "number": 4,
            "rect": (6, 1068, 939, 1338),
            "marker": (928, 1054),
            "line_end": (928, 1068),
            "color": ACCENT,
        },
    ],
    [
        {"number": 1, "text": "Usage insights panel", "color": ACCENT},
        {"number": 2, "text": "All-time cache and totals", "color": MONEY},
        {"number": 3, "text": "Activity chart", "color": ACCENT},
        {"number": 4, "text": "This session totals", "color": ACCENT},
    ],
)

annotate(
    "desktop-turns.png",
    "desktop-turns-annotated.png",
    [
        {
            "number": 1,
            "rect": (588, 88, 752, 132),
            "marker": (765, 110),
            "line_end": (752, 110),
            "color": ACCENT,
        },
        {
            "number": 2,
            "rect": (6, 190, 939, 604),
            "marker": (24, 619),
            "line_end": (24, 604),
            "color": MONEY,
        },
        {
            "number": 3,
            "rect": (6, 629, 939, 865),
            "marker": (24, 880),
            "line_end": (24, 865),
            "color": ACCENT,
        },
        {
            "number": 4,
            "rect": (6, 890, 939, 1166),
            "marker": (24, 1181),
            "line_end": (24, 1166),
            "color": ACCENT,
        },
    ],
    [
        {"number": 1, "text": "Turns insights panel", "color": ACCENT},
        {"number": 2, "text": "Session summary", "color": MONEY},
        {"number": 3, "text": "Tokens per turn", "color": ACCENT},
        {"number": 4, "text": "Turn cards: cost and stats", "color": ACCENT},
    ],
)

old = IMAGES / "desktop-turns-go-annotated.png"
if old.exists():
    old.unlink()

print("wrote desktop-overview-annotated.png and desktop-turns-annotated.png")
