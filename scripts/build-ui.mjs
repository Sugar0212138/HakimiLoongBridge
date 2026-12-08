import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const projectUrl = new URL("../", import.meta.url);
const fromRoot = (rel) => fileURLToPath(new URL(rel, projectUrl));

function escapeTagClose(source, tagName) {
  const re = new RegExp(`</${tagName}`, "gi");
  return source.replace(re, `<\\/${tagName}`);
}

function spliceSlot(documentHtml, slotToken, replacement) {
  const idx = documentHtml.indexOf(slotToken);
  if (idx < 0) {
    throw new Error(`Template slot not found: ${slotToken}`);
  }
  return documentHtml.slice(0, idx) + replacement + documentHtml.slice(idx + slotToken.length);
}

async function bundleSidebar() {
  const [templateHtml, rawCss, studioCss, compiled] = await Promise.all([
    readFile(fromRoot("src/ui/index.html"), "utf8"),
    readFile(fromRoot("src/ui/styles.css"), "utf8"),
    readFile(fromRoot("src/ui/studio.css"), "utf8"),
    esbuild.build({
      entryPoints: [fromRoot("src/ui/app.ts")],
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      minify: true,
      write: false,
      metafile: true,
    }),
  ]);

  const jsBundle = compiled.outputFiles?.[0]?.text;
  if (!jsBundle) {
    throw new Error("esbuild produced no JavaScript output");
  }

  const combinedCss = `${rawCss}\n\n${studioCss}`;
  const styledHtml = spliceSlot(
    templateHtml,
    "<!--__APP_STYLES__-->",
    `<style>\n${escapeTagClose(combinedCss, "style")}\n</style>`
  );
  const assembledHtml = spliceSlot(
    styledHtml,
    "<!--__APP_SCRIPT__-->",
    `<script type="module">\n${escapeTagClose(jsBundle, "script")}\n</script>`
  );

  // Sanity-check that the inlined script tag still parses cleanly as ESM
  const openTag = '<script type="module">\n';
  const closeTag = "\n</script>";
  const start = assembledHtml.indexOf(openTag);
  const end = assembledHtml.lastIndexOf(closeTag);
  if (start < 0 || end <= start) {
    throw new Error("Assembled HTML is missing the inlined module script block");
  }
  const embeddedModule = assembledHtml.slice(start + openTag.length, end);
  await esbuild.transform(embeddedModule, { loader: "js", format: "esm" });

  const distDir = fromRoot("dist");
  const outFile = fromRoot("dist/monitor.html");
  await mkdir(distDir, { recursive: true });
  await writeFile(outFile, assembledHtml, "utf8");

  const kb = (Buffer.byteLength(assembledHtml, "utf8") / 1024).toFixed(1);
  console.log(`monitor.html written (${kb} KB) -> ${outFile}`);
}

await bundleSidebar();
