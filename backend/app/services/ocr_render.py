"""Render a single bounded grayscale PDF page for Tesseract in a child process."""

from __future__ import annotations

import sys

import pypdfium2


def render(data: bytes, page_index: int) -> bytes:
    with pypdfium2.PdfDocument(data) as pdf:
        page = pdf[page_index]
        scale = 1800 / max(page.get_size())
        bitmap = page.render(scale=scale, grayscale=True)
        try:
            data = bytes(bitmap.buffer)
            pixels = b"".join(
                data[row : row + bitmap.width]
                for row in range(0, bitmap.stride * bitmap.height, bitmap.stride)
            )
            return f"P5\n{bitmap.width} {bitmap.height}\n255\n".encode("ascii") + pixels
        finally:
            bitmap.close()
            page.close()


if __name__ == "__main__":
    sys.stdout.buffer.write(render(sys.stdin.buffer.read(), int(sys.argv[1])))
