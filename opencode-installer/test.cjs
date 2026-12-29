const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { spawn } = require("node:child_process");
const http = require("node:http");
const { once } = require("node:events");
const cli = path.resolve("dist/relay-setup.cjs");
const key = "rl_" + "z".repeat(43);
async function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "relay тест "));
  const config = path.join(home, "cfg/opencode"),
    data = path.join(home, "data/opencode");
  const requests = [];
  const server = http.createServer((r, s) => {
    requests.push(r.url);
    if (r.url === "/redirect/v1/models") {
      s.writeHead(302, { Location: "/v1/models" });
      s.end();
      return;
    }
    if (r.headers.authorization !== "Bearer " + key) {
      s.writeHead(401);
      s.end();
      return;
    }
    s.end(JSON.stringify({ data: [{ id: "sample" }] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  t.after(() => {
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const run = async (args, secret = "", extra = {}) => {
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.dirname(config),
      XDG_DATA_HOME: path.dirname(data),
      OPENCODE_CONFIG: "",
      ...extra,
    };
    const p = spawn(process.execPath, [cli, ...args], { env, cwd: home });
    let out = "";
    for (const s of [p.stdout, p.stderr])
      s.on("data", (data) => {
        out += data;
      });
    p.stdin.on("error", () => {});
    p.stdin.end(secret);
    const [code] = await once(p, "close");
    assert(!out.includes(key));
    return { code, out };
  };
  const install = async (...opts) => {
    const { code, out } = await run(
      ["--key-stdin", "--url", url, ...opts],
      key,
    );
    assert.equal(code, 0, out);
  };
  return { home, config, data, url, requests, install, run };
}
const read = (file) => fs.readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));
test("both versions, no secrets in config, update is offline and idempotent", async (t) => {
  const { config, data, url, requests, install, run } = await fixture(t);
  await install("--major", "both");
  assert.deepEqual(requests, ["/v1/models"]);
  const configFile = path.join(config, "opencode.jsonc");
  const settings = json(configFile);
  assert.deepEqual(settings.plugin, ["./relay-v1"]);
  assert.deepEqual(settings.plugins, ["./relay-v2"]);
  assert.equal(settings.provider.relay.options.baseURL, url + "/v1");
  assert.equal(json(path.join(data, "auth.json")).relay.key, key);
  assert(!read(configFile).includes(key));
  assert(!read(path.join(config, "relay-quota.json")).includes(key));
  assert.deepEqual(json(path.join(config, "cli.json")).plugins, [
    "./relay-quota-v2",
  ]);
  assert.deepEqual(json(path.join(config, "tui.json")).plugin, [
    "./relay-quota.tsx",
  ]);
  const updated = await run(["--update"]);
  assert.equal(updated.code, 0, updated.out);
  assert.deepEqual(requests, ["/v1/models"]);
  await install();
  assert.equal(fs.readdirSync(path.join(data, "relay-backups")).length, 1);
});
test("preserves JSONC comments, other plugins, model, permissions and auth, backs up legacy", async (t) => {
  const { config, data, install } = await fixture(t);
  fs.mkdirSync(path.join(config, "plugins"), { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  const legacy = path.join(config, "plugins/relay-dots.js");
  fs.writeFileSync(legacy, "export const RelayDots=()=>{}");
  const doc = path.join(config, "opencode.jsonc");
  const original =
    '{\n// hello\n"plugin":["./other"], "model":"other/m", "permission":"ask", "enabled_providers":["other"], "provider":{"other":{}, "relay":{"models":{"demo":{"name":"My model"}}}},\n}';
  fs.writeFileSync(doc, original);
  fs.writeFileSync(path.join(data, "auth.json"), '{"other":{"key":"keep"}}');
  await install("--major", "1");
  const body = read(doc);
  for (const entry of [
    "// hello",
    "./other",
    "other/m",
    "ask",
    "My model",
    "./relay-v1",
  ])
    assert(body.includes(entry), body);
  assert.equal(json(path.join(data, "auth.json")).other.key, "keep");
  assert(!fs.existsSync(legacy));
  assert(!fs.existsSync(path.join(config, "cli.json")));
  const backup = path.join(data, "relay-backups");
  const folder = path.join(backup, fs.readdirSync(backup)[0]);
  const manifest = json(path.join(folder, "manifest.json"));
  assert.equal(
    read(path.join(folder, manifest.find((f) => f.file === doc).backup)),
    original,
  );
  await install("--major", "1");
  assert.equal(read(doc), body);
});
test("separate v2 config with absolute path, no v1 changes", async (t) => {
  const { config, home, install } = await fixture(t);
  const f = path.join(home, "custom.jsonc");
  fs.writeFileSync(f, '{"plugins":["other"]}');
  await install("--major", "2", "--config-v2", f);
  assert.deepEqual(json(f).plugins, [
    "other",
    path.join(config, "relay-v2").replaceAll("\\", "/"),
  ]);
  assert(!fs.existsSync(path.join(config, "opencode.jsonc")));
  assert(!fs.existsSync(path.join(config, "relay-v1")));
});
test("bad key, redirect, remote HTTP and malformed input cause no writes", async (t) => {
  const { config, data, url, requests, run } = await fixture(t);
  for (const [address, secret] of [
    [url, key.replaceAll("z", "y")],
    [url + "/redirect", key],
    ["http://invalid.example", key],
    [url, "bad"],
  ]) {
    const result = await run(["--key-stdin", "--url", address], secret);
    assert.notEqual(result.code, 0);
    assert(!fs.existsSync(config));
    assert(!fs.existsSync(data));
  }
  assert.deepEqual(requests, ["/v1/models", "/redirect/v1/models"]);
});
test("invalid config aborts before contacting server", async (t) => {
  const { config, url, requests, run } = await fixture(t);
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, "tui.json"), "{bad");
  assert.notEqual((await run(["--key-stdin", "--url", url], key)).code, 0);
  assert.deepEqual(requests, []);
  assert.deepEqual(fs.readdirSync(config), ["tui.json"]);
});
test("write failure restores every modified file", async (t) => {
  const { config, home, url, run } = await fixture(t);
  const hook = path.join(home, "failure.cjs");
  fs.writeFileSync(
    hook,
    "const fs=require('fs'),orig=fs.renameSync;fs.renameSync=(a,b)=>{if(b.endsWith('relay-core.js'))throw Error('test');return orig(a,b)}",
  );
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, "opencode.jsonc"), '{"model":"keep"}');
  const result = await run(["--key-stdin", "--url", url], key, {
    NODE_OPTIONS: '--require "' + hook.replaceAll("\\", "/") + '"',
  });
  assert.notEqual(result.code, 0);
  assert.match(result.out, /Изменения отменены/);
  assert.equal(read(path.join(config, "opencode.jsonc")), '{"model":"keep"}');
  assert.deepEqual(fs.readdirSync(config), ["opencode.jsonc"]);
});
test("offline update preserves environment authentication", async (t) => {
  const { config, data, run, url, requests } = await fixture(t);
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(
    path.join(config, "relay-quota.json"),
    JSON.stringify({ auth: "env", baseURL: url + "/v1" }),
  );
  const result = await run(["--update", "--major", "1"]);
  assert.equal(result.code, 0, result.out);
  assert.equal(
    json(path.join(config, "opencode.jsonc")).provider.relay.options.apiKey,
    "{env:RELAY_KEY}",
  );
  assert(!fs.existsSync(path.join(data, "auth.json")));
  assert.deepEqual(requests, []);
});
test("V1 image tools work without npm install", async (t) => {
  const { config, install } = await fixture(t);
  await install("--major", "1");
  const { RelayDots } = await import(
    require("node:url").pathToFileURL(path.join(config, "relay-dots.js")).href
  );
  const plugin = await RelayDots({ client: {} });
  try {
    assert(plugin.tool.relay_image_generate.args.prompt.parse("new"));
    assert(plugin.tool.relay_image_edit.args.output.parse("file.png"));
  } finally {
    await plugin.dispose();
  }
});
