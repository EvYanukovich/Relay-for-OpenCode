// Run from the client directory with Node 24+. No network, accounts or model calls.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { catalog, imageClient, executeImage } from "../relay-core.js";
import { RelayDots } from "../relay-dots.js";
import plugin from "../relay-v2/server.ts";

const key = "rl_" + "a".repeat(43),
  base = "https://relay.example/v1",
  link = { base, key };
test("catalog, access revocation, provider isolation and tools", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "relay-spec-"));
  const original = globalThis.fetch;
  const saved = { ...process.env };
  t.after(() => {
    globalThis.fetch = original;
    process.env = saved;
    rmSync(root, { recursive: true, force: true });
  });
  process.env.XDG_CONFIG_HOME = root;
  process.env.RELAY_KEY = key;
  mkdirSync(join(root, "opencode"));
  writeFileSync(
    join(root, "opencode", "relay-quota.json"),
    JSON.stringify({ auth: "env", baseURL: base }),
  );
  let ids = ["new", "dot", "new"],
    status = 200;
  const urls = [];
  globalThis.fetch = async (url, options) => {
    urls.push(url);
    assert.ok([base+"/models",base+"/models?view=tariffs"].includes(url));
    assert.equal(options.headers.Authorization, "Bearer " + key);
    assert.equal(options.redirect, "error");
    return Response.json({ data: ids.map((id) => ({ id })) }, { status });
  };
  assert.equal(
    imageClient({ key, options: { baseURL: "http://example.org" } }),
    undefined,
  );
  assert.deepEqual(await catalog(link), ["dot", "new"]);
  ids = ["__proto__"];
  assert.equal(await catalog(link), undefined);
  ids = [];
  assert.deepEqual(await catalog(link), []);
  status = 401;
  assert.deepEqual(await catalog(link), []);
  status = 502;
  assert.equal(await catalog(link), undefined);
  status = 200;
  ids = ["dot", "new"];
  const v1 = await RelayDots({ client: {} });
  const cfg = {
    provider: {
      other: { models: { keep: {} } },
      relay: {
        options: { baseURL: base },
        models: { gone: {}, new: { name: "User name", attachment: false } },
      },
    },
  };
  await v1.config(cfg);
  const req = { headers: {} };
  await v1["chat.headers"]({
    sessionID: "ses_1", model: { providerID: "relay", id: "dot" },
    message: { id: "msg_current" }, provider: { options: {} },
  }, req);
  assert.equal(req.headers["x-relay-dot-live"], "1");
  await v1.dispose();
  assert.deepEqual(Object.keys(cfg.provider.relay.models), ["dot", "new"]);
  assert.equal(cfg.provider.relay.models.new.name, "User name");
  assert.equal(cfg.provider.relay.models.new.attachment, false);
  assert.equal(cfg.provider.relay.models.dot.attachment, true);
  assert.ok(cfg.provider.other.models.keep);
  const hooks = {},
    tools = {},
    available = new Map();
  let command, transform;
  function reload() {
    available.clear();
    available.set("gone", { id: "gone", providerID: "relay", enabled: true });
    transform({
      list: () => [...available.values()],
      get: (_, id) => available.get(id),
      update: (_, id, fn) => {
        const m = available.get(id) || {
          id,
          providerID: "relay",
          capabilities: {},
        };
        fn(m);
        available.set(id, m);
      },
    });
  }
  const dispose = await plugin.setup({
    location: { directory: root },
    permission: {
      assert: () => {
        throw Error("denied");
      },
    },
    provider: { transform: (fn) => fn({ get: () => ({}) }) },
    model: {
      transform: (fn) => {
        transform = fn;
        reload();
      },
      reload,
    },
    tool: { transform: (fn) => fn({ add: (t) => (tools[t.name] = t) }) },
    rpc: {
      register: (rpc, handlers) => {
        command = handlers.refresh;
      },
    },
    session: {
      hook: (k, f) => (hooks[k] = f),
      context: async () => [
        { id: "msg_old", type: "user" },
        {
          id: "msg_a",
          type: "assistant",
          model: { providerID: "other", id: "dot" },
        },
        { id: "msg_current", type: "user" },
      ],
    },
  });
  t.after(dispose);
  assert.equal(available.get("gone").enabled, false);
  assert.equal(available.get("new").enabled, true);
  const ctx = {
    sessionID: "ses_1",
    model: { providerID: "relay", id: "dot" },
    kind: "primary",
    tools: { ...tools },
    headers: {},
    messages: [
      { id: "msg_old", role: "user" },
      { id: "msg_a", role: "assistant" },
      { id: "msg_current", role: "user" },
    ],
  };
  await hooks.context(ctx);
  assert.equal(ctx.messages.length, 1);
  await hooks["model.request"](ctx);
  assert.equal(ctx.headers["x-relay-turn"], "msg_current");
  assert.equal(ctx.headers["x-relay-chat"], "ses_1");
  assert.equal(ctx.headers["x-relay-dot-live"], "1");
  assert.equal(ctx.headers["x-relay-aux"], undefined);
  await hooks["model.request"]({ ...ctx, kind: "title" });
  assert.equal(ctx.headers["x-relay-aux"], "title");
  assert.throws(() =>
    hooks["http.request"]({
      ...ctx,
      request: new Request("https://other.example/"),
    }),
  );
  await assert.rejects(
    tools.relay_image_generate.execute(
      { output: "demo.png", prompt: "test" },
      { sessionID: "ses_1" },
    ),
    /denied/,
  );
  await assert.rejects(
    executeImage(false, { output: "../escape.png" }, {}, link),
    /относительный/,
  );
  assert.ok(urls.every((u) => u.startsWith(base+"/models")));
  status = 503;
  await command();
  assert.equal(available.get("new").enabled, true);
  status = 200;
  ids = ["next"];
  await command();
  assert.equal(available.get("next").enabled, true);
  assert.equal(available.get("dot"), undefined);
});

test("GPT effort menu and per-route preferences", async () => {
  const { relayHeaders, preference } = await import("../relay-core.js");
  const { relayMenu } = await import("../relay-menu.js");
  const root = mkdtempSync(join(tmpdir(),"relay-effort-"));
  const old=process.env.XDG_CONFIG_HOME, before=globalThis.fetch;
  try {
    process.env.XDG_CONFIG_HOME=root;
    mkdirSync(join(root,"opencode"));
    const answers=["effort","high","effort","default"];
    globalThis.fetch=async url => Response.json(url.includes("/models") ?
      {data:[{id:"a",reasoning_efforts:["low","high"]},{id:"dot",dot:true}]} : {limit:0});
    const menu=relayMenu({session:()=>null,connection:()=>({url:base+"/quota",key}),
      change:()=>{},select:async(_,items)=>{let choice=answers.shift(); assert(items.some(i=>i.value===choice));return choice;},alert:()=>{}});
    await menu();
    const header=(model,aux=false,url=base)=>relayHeaders("ses","msg",aux,model,url)["x-relay-reasoning-effort"];
    assert.equal(header("a"),"high");
    assert.equal(header("a",true),undefined);
    assert.equal(header("a",false,base+"2"),undefined);
    assert.equal(header("b"),undefined);
    preference("mode","max");
    assert.equal(header("a"),undefined);
    preference("mode","direct");
    await menu();
    assert.equal(header("a"),undefined);
  } finally {
    globalThis.fetch=before;
    if(old===undefined)delete process.env.XDG_CONFIG_HOME;else process.env.XDG_CONFIG_HOME=old;
    rmSync(root,{recursive:true,force:true});
  }
});
