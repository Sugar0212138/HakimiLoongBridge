import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { buildHelp } from "./build-help.mjs";
import { buildLoaders } from "./build-plugin-loaders.mjs";
import { compilePlugins } from "../src/backend/plugin-runtime.mjs";
import { desktopDefinitions } from "../src/desktop/desktop-plugins.mjs";
import { loaders } from "../src/desktop/plugin-loaders.mjs";
import { loaders as backendLoaders } from "../src/backend/plugin-loaders.mjs";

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
  const manual = await readFile(fromRoot("docs/user-manual.md"), "utf8");
  const [templateHtml, rawCss, studioCss, boardCss, centerCss, compiled] = await Promise.all([
    readFile(fromRoot("src/ui/index.html"), "utf8"),
    readFile(fromRoot("src/ui/styles.css"), "utf8"),
    readFile(fromRoot("src/ui/studio.css"), "utf8"),
    readFile(fromRoot("src/ui/collaboration.css"), "utf8"),
    readFile(fromRoot("src/ui/project-center.css"), "utf8"),
    esbuild.build({
      entryPoints: [fromRoot("src/ui/app.ts")],
      define: { __BRIDGE_HELP__: JSON.stringify(buildHelp(manual)) },
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      // Both the HTML template and the desktop response declare UTF-8.
      // Keep Chinese UI and manual text in that encoding instead of JS escapes.
      charset: "utf8",
      minify: true,
      write: false,
      metafile: true,
    }),
  ]);

  const jsBundle = compiled.outputFiles?.[0]?.text;
  if (!jsBundle) {
    throw new Error("esbuild produced no JavaScript output");
  }

  const combinedCss = [rawCss,studioCss,boardCss,centerCss].join("\n\n");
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

await buildLoaders();
const {modules}=compilePlugins(desktopDefinitions());
if(modules.size!==Object.keys(loaders).length+Object.keys(backendLoaders).length||
    [...modules.keys()].some(id=>!Object.hasOwn(loaders,id)&&!Object.hasOwn(backendLoaders,id)))
  throw Error("扩展清单与加载表不一致");
await bundleSidebar();
