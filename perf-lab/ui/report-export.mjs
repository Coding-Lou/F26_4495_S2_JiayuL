// Builds a self-contained, offline report.html from a result.json object using the same renderer as the live UI.
// Usage (orchestrator or CLI):  import { renderReportHtml } from "../ui/report-export.mjs";  const html = renderReportHtml(result);
// The output has inline CSS, JS and data, no network references, and the banner RECORDED TEST RUN.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const JS_ORDER = ["js/util.js", "js/charts.js", "js/content.js", "js/events-content.js", "js/events-live.js", "js/events-arch.js", "js/events-trace.js", "js/events-faults.js", "js/events-compare.js", "js/eventsview.js", "js/resultview.js", "report.js"];
const read = (p) => readFileSync(join(DIR, p), "utf8");

export function renderReportHtml(result) {
  const css = read("app.css");
  const js = JS_ORDER.map(read).join("\n;\n");
  const LS = String.fromCharCode(0x2028), PS = String.fromCharCode(0x2029);
  const data = JSON.stringify(result).replace(/</g, "\\u003c").split(LS).join("\\u2028").split(PS).join("\\u2029");
  // Replacer functions: no "$&" style substitutions inside inlined text.
  return read("report-template.html")
    .replace("/*__CSS__*/", () => css.replace(/<\/style/gi, "<\\/style"))
    .replace("/*__JS__*/", () => js.replace(/<\/script/gi, "<\\/script"))
    .replace("/*__DATA__*/", () => data);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , input, output] = process.argv;
  if (!input) { console.error("usage: node report-export.mjs result.json [report.html]"); process.exit(2); }
  const html = renderReportHtml(JSON.parse(readFileSync(input, "utf8")));
  if (output) { (await import("node:fs")).writeFileSync(output, html); console.log("wrote " + output); } else process.stdout.write(html);
}
