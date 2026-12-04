import { build, transform } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const entryTs = path.join(root, "src", "ui", "app.ts");
const entryCss = path.join(root, "src", "ui", "styles.css");
const templatePath = path.join(root, "src", "ui", "index.html");

const jsResult = await build({
  entryPoints: [entryTs],
  bundle: true,
  format: "esm",
  target: ["es2022"],
  minify: true,
  write: false,
  logLevel: "silent",
});

const jsCode = jsResult.outputFiles[0].text;
const cssCode = fs.existsSync(entryCss) ? fs.readFileSync(entryCss, "utf8") : "";
const template = fs.readFileSync(templatePath, "utf8");

const styleMarker = "<!--__APP_STYLES__-->";
const scriptMarker = "<!--__APP_SCRIPT__-->";
if (!template.includes(scriptMarker)) {
  throw new Error(`Missing ${scriptMarker} placeholder in src/ui/index.html`);
}

let finalHtml = template;
if (finalHtml.includes(styleMarker)) {
  const safeCss = cssCode.replace(/<\/style>/gi, "<\\/style>");
  finalHtml = finalHtml.replace(styleMarker, () => `<style>\n${safeCss}\n</style>`);
}

const safeJs = jsCode.replace(/<\/script>/gi, "<\\/script>");
finalHtml = finalHtml.replace(scriptMarker, () => `<script type="module">\n${safeJs}\n</script>`);

// Verify embedded ES module syntax cleanly
const match = finalHtml.match(/<script type="module">\n([\s\S]*?)\n<\/script>/);
if (!match) {
  throw new Error("Failed to locate injected module script in output HTML");
}
await transform(match[1], { loader: "js", format: "esm", sourcefile: "dist/monitor.html#script" });

fs.mkdirSync(path.join(root, "dist"), { recursive: true });
const outPath = path.join(root, "dist", "monitor.html");
fs.writeFileSync(outPath, finalHtml, "utf8");
console.log(`Built & verified ${outPath} (${(Buffer.byteLength(finalHtml, "utf8") / 1024).toFixed(1)} KB)`);
