"""Read one version of a paper with PDFium. Page numbers on the wire are 1-based."""
import json
import sys
from contextlib import closing

import pypdfium2 as pdfium


def main():
    action, source = sys.argv[1:3]
    with pdfium.PdfDocument(source) as doc:
        if not 1 <= len(doc) <= 500:
            raise ValueError("Evidence mode supports PDFs of 1 to 500 pages")
        if action == "index":
            pages = []
            for page in doc:
                with closing(page), closing(page.get_textpage()) as text:
                    pages.append(text.get_text_bounded().replace("\r\n", "\n"))
            sections = []
            for item in doc.get_toc():
                dest = item.get_dest()
                index = dest.get_index() if dest else None
                if index is not None and 0 <= index < len(doc):
                    sections.append(dict(title=item.get_title(), page=index + 1, level=item.level))
            print(json.dumps(dict(pages=pages, sections=sections), ensure_ascii=False))
        elif action == "image":
            number = int(sys.argv[3])
            if not 1 <= number <= len(doc):
                raise ValueError("Invalid PDF page number")
            with closing(doc[number - 1]) as page:
                scale = 1800 / max(page.get_size())
                with closing(page.render(scale=scale)) as bitmap:
                    bitmap.to_pil().save(sys.argv[4], format="PNG")
        else:
            raise ValueError("Unknown PDF operation")


if __name__ == "__main__":
    main()
