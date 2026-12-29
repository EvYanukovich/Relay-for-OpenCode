// Promise plugin. 2.0.x local plugins cannot always resolve @opencode/plugin.
// Its define() is an identity function, so export the plugin directly.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
  catalog,
  modelLabel,
  relayHeaders,
  shortRates,
  userLink,
  executeImage,
  imageDescription,
  sameList,
  imageApproval,
  modelRpc,
} from "../relay-core.js";

const relay = (m) => m?.providerID === "relay";
const dot = (m) => relay(m) && m.id === "dot";
const provider = "relay";
const files = ["write", "edit"];
const imageNames = ["relay_image_generate", "relay_image_edit"];

async function legacyApproval(ctx) {
  const pending = new Map();
  const rpc = await ctx.rpc.register(imageApproval, {
    reply: async ({ id, allow }) => {
      const resolve = pending.get(id);
      resolve?.(allow === true);
      return { accepted: !!resolve };
    },
  });
  return {
    async ask(c, permission, path) {
      c.signal.throwIfAborted();
      const id = randomUUID();
      const ok = await new Promise((resolve) => {
        const cancel = () => finish(false);
        const timer = setTimeout(cancel, 90000);
        function finish(value) {
          clearTimeout(timer);
          pending.delete(id);
          c.signal.removeEventListener("abort", cancel);
          resolve(value);
        }
        pending.set(id, finish);
        c.signal.addEventListener("abort", cancel, { once: true });
        rpc.events
          .emit("ask", { sessionID: c.sessionID, id, permission, path })
          .catch(cancel);
      });
      if (!ok)
        throw new Error(
          "OpenCode не получил разрешение на " + permission + ".",
        );
    },
    stop() {
      for (const finish of pending.values()) finish(false);
    },
  };
}
// 2.0.x has no permission.assert. Respect agent and session rules in order.
// Only the new file and explicitly named local image sources are considered.
function matches(pattern, value) {
  const glob = pattern
    .replaceAll("\\", "/")
    .split("*")
    .map((p) => p.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&"))
    .join(".*");
  return new RegExp(
    "^" + glob + "$",
    process.platform === "win32" ? "i" : "",
  ).test(value.replaceAll("\\", "/"));
}
async function permission(
  ctx,
  approval,
  c,
  { permission, patterns, metadata },
) {
  const { sessionID, agent } = c;
  const resources = patterns.map((p) => resolve(ctx.location.directory, p));
  if (ctx.permission.assert)
    return ctx.permission.assert({
      sessionID,
      agent,
      action: permission,
      resources,
      metadata,
      source: { type: "tool", messageID: c.messageID, id: c.id },
    });
  const [agents, session] = await Promise.all([
    ctx.agent.list(),
    ctx.session.get({ sessionID }),
  ]);
  const current = agents.data.find((a) => a.id === agent);
  if (!current) throw new Error("OpenCode не сообщил разрешения агента.");
  const rules = [...current.permissions, ...(session.permissions || [])];
  for (let i = 0; i < patterns.length; i++) {
    const rule = rules.findLast(
      (r) =>
        matches(r.action, permission) &&
        [resources[i], patterns[i]].some((p) => matches(r.resource, p)),
    );
    if (rule?.effect === "ask") {
      await approval.ask(c, permission, resources[i]);
      continue;
    }
    if (rule?.effect !== "allow")
      throw new Error(
        "OpenCode не разрешил " + permission + " для " + patterns[i] + ".",
      );
  }
}

function addImageTools(ctx, editor, turns, approval) {
  for (const name of imageNames) {
    const edit = name === imageNames[1];
    editor.add({
      name,
      description: imageDescription(edit),
      options: { codemode: false, permission: name },
      input: {
        type: "object",
        additionalProperties: false,
        required: ["prompt", "output", ...(edit ? ["sources"] : [])],
        properties: {
          prompt: { type: "string", minLength: 1 },
          output: {
            type: "string",
            description: "New relative PNG path in the workspace",
          },
          ...(edit
            ? {
                sources: {
                  type: "array",
                  items: { type: "string" },
                  minItems: 1,
                  maxItems: 4,
                  description:
                    "Relative PNG/JPEG/WebP paths or attachment:1 to attachment:4",
                },
              }
            : {}),
          quality: { type: "string", enum: ["auto", "low", "medium", "high"] },
        },
      },
      async execute(args, c) {
        const turn = turns.get(c.sessionID);
        if (!turn) throw new Error("Выберите модель Relay.");
        const result = await executeImage(
          edit,
          args,
          {
            sessionID: c.sessionID,
            directory: ctx.location.directory,
            abort: c.signal,
            ask: (r) => permission(ctx, approval, c, r),
            metadata: (x) => c.progress(x),
          },
          turn.link,
          async () => {
            const history = await ctx.session.context({
              sessionID: c.sessionID,
            });
            const user = history.find(
              (m) => m.id === turn.id && m.type === "user",
            );
            return (user?.files || [])
              .filter((f) => f.mime?.startsWith("image/"))
              .map((f) => ({ url: "data:" + f.mime + ";base64," + f.data }));
          },
        );
        return { content: result.output, metadata: result.metadata };
      },
    });
  }
}

// Associate only a user's Dot turns and matching responses. Synthetic messages,
// injected instructions and messages from other providers never become Dot input.
async function dotContext(ctx, x, last) {
  const history = await ctx.session.context({ sessionID: x.sessionID });
  const permitted = new Set([last.id]);
  let user;
  for (const m of history) {
    if (m.type === "user") user = m.id;
    if (m.type === "assistant" && dot(m.model)) {
      permitted.add(m.id);
      if (user) permitted.add(user);
    }
  }
  let keep = false;
  x.messages = x.messages.filter((m) => {
    if (m.role === "tool") return keep;
    keep = permitted.has(m.id) && ["assistant", "user"].includes(m.role);
    return keep;
  });
  x.system = [];
}

export default {
  id: "relay-bridge",
  async setup(ctx) {
    const turns = new Map();
    let link = userLink(),
      info = {},
      ids = await catalog(link, info),
      busy = false,
      stopped = false;
    if (!link) return;
    const sync = async () => {
      if (stopped || busy) return;
      busy = true;
      try {
        const next = userLink();
        if (!next || next.base !== link.base) return;
        const nextInfo = {},
          result = await catalog(next, nextInfo);
        if (stopped || !result) return;
        link = next;
        const signature = (i) =>
          i.data?.map((m) => [m.id, shortRates(m), m.available]);
        if (
          !sameList(result, ids) ||
          !sameList(signature(nextInfo), signature(info))
        ) {
          const oldInfo = info;
          info = nextInfo;
          const old = ids;
          ids = result;
          try {
            await ctx.model.reload();
          } catch {
            ids = old;
            info = oldInfo;
            return;
          }
        }
        return ids.length;
      } finally {
        busy = false;
      }
    };
    await ctx.provider.transform((ed) => {
      if (!ed.get(provider))
        ed.add({
          info: {
            id: provider,
            name: "Relay",
            activation: "enabled",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: link.base, provider },
          },
          models: [],
        });
    });
    await ctx.model.transform((ed) => {
      if (!ids) return;
      const wanted = new Set(ids);
      for (const m of ed.list(provider)) {
        if (m.providerID === provider && !wanted.has(m.id))
          ed.update(provider, m.id, (x) => {
            x.enabled = false;
          });
      }
      for (const id of ids) {
        const old = ed.get(provider, id);
        ed.update(provider, id, (m) => {
          m.modelID = id;
          m.name = modelLabel(id, info, old?.name?.split(" · ")[0]);
          m.enabled = true;
          if (!old || id === "dot") {
            m.capabilities.tools = true;
            m.capabilities.input = ["text", "image"];
            m.capabilities.output = ["text"];
          }
        });
      }
    });
    const approval = ctx.permission.assert
      ? undefined
      : await legacyApproval(ctx);
    await ctx.tool.transform((ed) => addImageTools(ctx, ed, turns, approval));
    await ctx.session.hook("context", async (x) => {
      turns.delete(x.sessionID);
      if (!relay(x.model)) {
        for (const n of imageNames) delete x.tools[n];
        return;
      }
      const last = x.messages.findLast(
        (m) => m.role === "user" && m.id?.startsWith("msg_"),
      );
      if (!last) throw new Error("Не найдено сообщение для Relay.");
      if (ids && !ids.includes(x.model.id))
        throw new Error(
          "Нет доступа к этой модели Relay. Обновите список моделей.",
        );
      if (turns.size >= 512) turns.delete(turns.keys().next().value);
      turns.set(x.sessionID, { id: last.id, link, model: x.model.id });
      for (const name of Object.keys(x.tools))
        if (name.startsWith("relaydot_") || name === "generate_image")
          delete x.tools[name];
      for (const name of files) {
        const t = x.tools[name];
        if (!t?.input?.properties?.path) continue;
        t.description =
          (name === "write"
            ? "Create new files with write(path,content). "
            : "Change files with edit(path,oldString,newString) after reading. ") +
          "Never embed file contents in terminal commands. " +
          t.description;
      }
      if (dot(x.model)) await dotContext(ctx, x, last);
    });
    await ctx.session.hook("model.request", (x) => {
      if (!relay(x.model)) return;
      x.baseURL = link.base;
      x.headers["x-relay-client"] = "opencode-1.7"; // Relay workspace protocol, independent of host version
      x.headers["x-opencode-session"] = x.sessionID;
      if (!dot(x.model)) {
        Object.assign(
          x.headers,
          relayHeaders(
            x.sessionID,
            turns.get(x.sessionID)?.id,
            x.kind !== "primary",
            x.model.id,
            link.base,
          ),
        );
        return;
      }
      const turn = turns.get(x.sessionID);
      if (x.kind === "primary" && turn?.model !== "dot")
        throw new Error("Не найден шаг Dot.");
      if (x.kind === "primary") x.headers["x-relay-dot-live"] = "1";
      x.headers["x-relay-chat"] = x.sessionID;
      x.headers["x-relay-turn"] = turn?.id || "msg_aux";
      if (x.kind !== "primary")
        x.headers["x-relay-aux"] = ["title", "compaction"].includes(x.kind)
          ? x.kind
          : "summary";
    });
    await ctx.session.hook("http.request", (x) => {
      if (!relay(x.model)) return;
      if (x.request.url !== link.base + "/chat/completions")
        throw new Error("Адрес запроса отличается от настроенного Relay.");
      x.request = new Request(x.request, { redirect: "error" });
      x.request.headers.set("Authorization", "Bearer " + link.key);
    });
    await ctx.rpc.register(modelRpc, {
      refresh: async () => {
        const count = await sync();
        return { ok: count !== undefined, count: count ?? 0 };
      },
    });
    const timer = setInterval(() => void sync().catch(() => {}), 60000);
    timer.unref?.();
    return () => {
      stopped = true;
      clearInterval(timer);
      approval?.stop();
      turns.clear();
    };
  },
};
