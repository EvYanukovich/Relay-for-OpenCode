const fs = require("node:fs"),
  path = require("node:path");
const esbuild = require("esbuild");
const read = (f) => fs.readFileSync(f, "utf8");
const plugin = path.resolve(__dirname, "../opencode");
const data = {};
for (const file of [
  "relay-core.js",
  "relay-menu.js",
  "relay-balance.tsx",
  "relay-dots.js",
  "relay-quota.tsx",
  "relay-v1/package.json",
  "relay-v1/relay-dots.js",
  "relay-v2/server.ts",
  "relay-quota-v2/tui.tsx",
  "relay-quota-v2/dots.tsx",
]) {
  data[file] = read(path.join(plugin, file));
}
// The V1 tool helper is an identity function with a Zod schema factory.
// Allow clean installations without writing to OpenCode's package.json or running npm.
const start = data["relay-dots.js"].indexOf("  } catch {");
const end = data["relay-dots.js"].indexOf("  function define(edit)");
if (
  start < 0 ||
  end < start ||
  !data["relay-dots.js"].slice(start, end).includes("@opencode-ai/plugin")
)
  throw Error("V1 plugin changed");
data["relay-dots.js"] =
  data["relay-dots.js"].slice(0, start) +
  '  } catch {\n    const { z } = await import("./relay-v1/zod.mjs");\n    tool = Object.assign((definition) => definition, { schema: z });\n  }\n' +
  data["relay-dots.js"].slice(end);
const zodDir = path.dirname(require.resolve("zod"));
data["relay-v1/zod.mjs"] = esbuild.buildSync({
  entryPoints: [path.join(zodDir, "index.js")],
  platform: "node",
  bundle: true,
  format: "esm",
  minify: true,
  write: false,
}).outputFiles[0].text;
data["relay-v1/ZOD-LICENSE.txt"] = read(path.join(zodDir, "LICENSE"));
const license = read(
  path.resolve(
    path.dirname(require.resolve("jsonc-parser")),
    "../../LICENSE.md",
  ),
);
const nodePaths = (process.env.NODE_PATH || "")
  .split(path.delimiter)
  .filter(Boolean);
const js = esbuild.buildSync({
  entryPoints: [path.resolve(__dirname, "setup.cjs")],
  platform: "node",
  target: "node18",
  bundle: true,
  write: false,
  nodePaths,
  define: { PLUGIN_DATA: JSON.stringify(data) },
}).outputFiles[0].text;
const body = "#!/usr/bin/env node\n/* jsonc-parser\n" + license + "\n*/\n" + js;
if (/rl_[\w-]{43}|\d+-\d+-\d+-\d+\.[\w.-]+\.com/.test(body))
  throw Error("Private data in package");
fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync("dist/relay-setup.cjs", body, { mode: 0o755 });
console.log(
  "OpenCode plugin",
  JSON.parse(data["relay-v1/package.json"]).version,
  Buffer.byteLength(body),
  "bytes",
);
