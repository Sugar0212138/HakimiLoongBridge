"""Read one version of a paper with PDFium. Page numbers on the wire are 1-based."""
import json
import sys
from contextlib import closing

import pypdfium2 as pdfium


def main():
    if sys.argv[1:] == ["check"]:
        from importlib.metadata import version
        from io import BytesIO

        with pdfium.PdfDocument.new() as doc:
            with closing(doc.new_page(16, 16)) as page, closing(page.render()) as bitmap:
                with bitmap.to_pil() as image, BytesIO() as output:
                    image.save(output, format="PNG")
        print("pypdfium2", version("pypdfium2"), "Pillow", version("Pillow"))
        return
    action, source = sys.argv[1:3]
    with pdfium.PdfDocument(source) as doc:
        if not 1 <= len(doc) <= 500:
            raise ValueError("Evidence mode supports PDFs of 1 to 500 pages")
        if action == "index":
            # Keep only the current page in Python. The caller publishes the
            # index only after a successful exit and a complete JSON parse.
            sys.stdout.write('{"pages":[')
            for number, page in enumerate(doc):
                with closing(page), closing(page.get_textpage()) as text:
                    if number:
                        sys.stdout.write(",")
                    json.dump(text.get_text_bounded().replace("\r\n", "\n"), sys.stdout, ensure_ascii=False)
            sys.stdout.write('],"sections":[')
            first = True
            for item in doc.get_toc():
                dest = item.get_dest()
                index = dest.get_index() if dest else None
                if index is not None and 0 <= index < len(doc):
                    if not first:
                        sys.stdout.write(",")
                    first = False
                    json.dump(dict(title=item.get_title(), page=index + 1, level=item.level),
                              sys.stdout, ensure_ascii=False)
            print("]}")
        elif action == "image":
            number = int(sys.argv[3])
            if not 1 <= number <= len(doc):
                raise ValueError("Invalid PDF page number")
            with closing(doc[number - 1]) as page:
                scale = 1800 / max(page.get_size())
                with closing(page.render(scale=scale)) as bitmap, bitmap.to_pil() as image:
                    image.save(sys.argv[4], format="PNG")
        else:
            raise ValueError("Unknown PDF operation")


if __name__ == "__main__":
    main()
