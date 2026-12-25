export function samplePdf(outline=false) {
  // Minimal printable PDF with a real cross-reference table.
  const pageText = "BT /F1 12 Tf 10 80 Td (Original evidence) Tj ET";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${pageText.length} >>\nstream\n${pageText}\nendstream`];
  if(outline) {
    objects[0]="<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R >>";
    objects[1]="<< /Type /Pages /Count 2 /Kids [3 0 R 6 0 R] >>";
    objects.push(objects[2],"<< /Type /Outlines /First 8 0 R /Last 9 0 R /Count 2 >>",
      "<< /Title (Overview) /Parent 7 0 R /Next 9 0 R /Dest [3 0 R /Fit] >>",
      "<< /Title (Details) /Parent 7 0 R /Prev 8 0 R /Dest [6 0 R /Fit] >>");
  }
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [i, obj] of objects.entries()) { offsets.push(pdf.length); pdf += `${i+1} 0 obj\n${obj}\nendobj\n`; }
  const start = pdf.length;
  pdf += "xref\n0 "+offsets.length+"\n0000000000 65535 f \n" + offsets.slice(1).map(n => String(n).padStart(10,"0")+" 00000 n \n").join("") +
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return pdf;
}
