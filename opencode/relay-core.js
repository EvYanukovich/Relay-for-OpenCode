// Shared by the OpenCode 1 server and the OpenCode 2 server and terminal.
import { homedir } from "node:os";
import { readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";

export function userLink() {
  try {
    const file = path.join(
      process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"),
      "opencode",
      "relay-quota.json",
    );
    const read = (p) =>
      JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
    const { baseURL, auth } = read(file);
    const key =
      auth === "opencode-v1"
        ? read(
            path.join(
              process.env.XDG_DATA_HOME ||
                path.join(homedir(), ".local", "share"),
              "opencode",
              "auth.json",
            ),
          ).relay?.key
        : process.env.RELAY_KEY;
    return imageClient({ options: { baseURL, apiKey: key } });
  } catch {
    return undefined;
  }
}

export const version = "1.16.0";
export const modes = {
  direct: "Вручную",
  eco: "Eco",
  auto: "Auto",
  max: "Max",
};
const prefs = () =>
  path.join(
    process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"),
    "opencode",
    "relay-ui.json",
  );
export function preferences() {
  try {
    const p = JSON.parse(readFileSync(prefs(), "utf8"));
    if (p && typeof p === "object" && !Array.isArray(p)) return p;
  } catch {}
  return {};
}
export function preference(key, value) {
  const p = preferences();
  p[key] = value;
  const file = prefs(),
    tmp = file + "." + process.pid + "." + Date.now() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(p, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw e;
  }
  return p;
}
export const effortNames = Object.freeze({
  default: "По умолчанию", low: "Low", medium: "Medium", high: "High",
  xhigh: "Extra High", max: "Max", ultra: "Ultra",
});
export function effortKey(base, id) {
  return "reasoning:" + encodeURIComponent(base) + ":" + encodeURIComponent(id);
}
export function relayHeaders(session, turn, aux, selected, base) {
  const p = preferences();
  const mode = p.mode;
  const h = {};
  if (aux) h["x-relay-aux"] = "summary";
  if (turn) h["x-relay-turn"] = turn;
  if (
    ["eco", "auto", "max"].includes(mode) &&
    !["eco", "auto", "max", "relay-eco", "relay-auto", "relay-max"].includes(
      selected,
    )
  )
    h["x-relay-mode"] = mode;
  if (base && selected && !aux && !h["x-relay-mode"]) {
    const level = p[effortKey(base, selected)];
    if (level && level !== "default" && Object.hasOwn(effortNames, level))
      h["x-relay-reasoning-effort"] = level;
  }
  const off = ["cache", "tools", "dedup", "pin", "rtk", "context"].filter(
    (f) => p["opt_" + f] === false,
  );
  if (off.length) h["x-relay-disable"] = off.join(",");
  return h;
}
export function shortRates(m) {
  const r = m?.price?.base;
  if (!r) return "";
  if (m.dot) return "0 кр.";
  return (
    [r.input, r.cached, r.output]
      .map((n) => Number((n * 1000).toFixed(3)))
      .join("/") + " кр./М"
  );
}
export function modelLabel(id, info, name) {
  if (info?.profiles?.[id]) return "Relay " + modes[info.profiles[id]];
  const m = info?.data?.find((x) => x.id === id);
  const label = id === "dot" ? "ChatGPT Dots" : name || id;
  return (
    label +
    (m?.price
      ? " · " + shortRates(m) + (m.available === false ? " · нет аккаунта" : "")
      : "")
  );
}
export async function catalog(link, info) {
  if (!link) return;
  try {
    const response = await fetch(
      link.base + (info ? "/models?view=tariffs" : "/models"),
      {
        headers: { Authorization: "Bearer " + link.key },
        signal: AbortSignal.timeout(4500),
        redirect: "error",
        cache: "no-store",
      },
    );
    if (response.status === 401 || response.status === 403) return [];
    if (!response.ok) return;
    const result = await response.json();
    const { data } = result;
    if (
      !Array.isArray(data) ||
      data.length > 5000 ||
      data.some(
        (m) =>
          typeof m?.id !== "string" ||
          !m.id ||
          m.id.length > 256 ||
          /[\s\x00-\x1f\x7f]/.test(m.id) ||
          Object.hasOwn(Object.prototype, m.id) ||
          m.id === "prototype",
      )
    )
      return;
    if (info) {
      info.data = data;
      info.profiles = Object.fromEntries(
        Object.entries(result.profiles || {}).filter(
          ([id, mode]) =>
            ["eco", "auto", "max"].includes(mode) &&
            (id === mode || id === "relay-" + mode),
        ),
      );
      info.version = result.version;
    }
    return [
      ...new Set([
        ...data.map((m) => m.id),
        ...Object.keys(info?.profiles || {}),
      ]),
    ].sort();
  } catch {
    return undefined;
  }
}

export const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function displayName(id) {
  return id === "dot" ? "ChatGPT Dots" : id;
}

const maxSource = 10 * 1024 * 1024;

export function imageClient(provider, turn) {
  const key = provider?.options?.apiKey || provider?.key;
  if (!/^rl_[\w-]{43}$/.test(key) || !provider?.options?.baseURL) return;
  const url = new URL(provider.options.baseURL);
  if (url.username || url.password || url.search || url.hash) return;
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
  )
    return;
  return { key, turn, base: url.href.replace(/\/$/, "") };
}

function relativeFile(name, output) {
  const parts = name.replaceAll("\\", "/").split("/");
  if (
    !name ||
    parts.some(
      (p) =>
        !p ||
        p.startsWith(".") ||
        /[:*?"<>|\x00-\x1f]|[. ]$/.test(p) ||
        /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p),
    ) ||
    !(output ? /\.png$/i : /\.(png|jpe?g|webp)$/i).test(name)
  )
    throw new Error(
      output
        ? "Укажите новый относительный путь .png в проекте."
        : "Нужен PNG, JPEG или WebP из проекта.",
    );
  return parts.join("/");
}

async function workspaceFile(root, rel, output) {
  let parent = root;
  const parts = rel.split("/");
  const file = parts.pop();
  for (const dir of parts) {
    parent = path.join(parent, dir);
    if (output) {
      try {
        await fs.mkdir(parent);
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
    }
    const stat = await fs.lstat(parent);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (await fs.realpath(parent)) !== parent
    )
      throw new Error("Ссылки на каталоги не поддерживаются.");
  }
  const full = path.join(parent, file);
  const info = await fs.lstat(full).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (output) {
    if (info)
      throw new Error(
        "Файл уже существует. Выберите другое имя PNG, чтобы сохранить оригинал.",
      );
  } else if (
    !info?.isFile() ||
    info.isSymbolicLink() ||
    info.nlink !== 1 ||
    info.size > maxSource
  )
    throw new Error("Проверьте исходный файл и его размер (до 10 МиБ).");
  return full;
}

export function imageDescription(edit) {
  return (
    (edit
      ? "Edit images using Codex. sources: relative workspace paths or attachment:1 for the first image attached to the latest user message. "
      : "Generate an image using the Codex subscription. ") +
    "Use only when requested. Save to a NEW relative PNG path. Never retry by shell or API."
  );
}
export async function executeImage(edit, args, ctx, link, loadAttachments) {
  const name = edit ? "relay_image_edit" : "relay_image_generate";
  if (!link)
    throw new Error(
      "Выберите модель Relay. Проверьте ключ и HTTPS-адрес Relay.",
    );
  const output = relativeFile(args.output, true);
  if (edit && (!args.sources.length || args.sources.length > 4))
    throw new Error("Для правки укажите от 1 до 4 исходников.");
  const refs = edit
    ? args.sources.map((p) =>
        /^attachment:[1-4]$/.test(p) ? p : relativeFile(p, false),
      )
    : [];
  const ask = (permission, patterns) =>
    ctx.ask({
      permission,
      patterns,
      always: patterns,
      metadata: { output, sources: refs, provider: "Codex" },
    });
  await ask(name, [output]);
  const files = refs.filter((p) => !p.startsWith("attachment:"));
  if (files.length) await ask("read", files);
  await ask("edit", [output]);
  const root = await fs.realpath(ctx.directory);
  await workspaceFile(root, output, true);
  const body = { prompt: args.prompt, quality: args.quality || "auto" };
  if (edit) {
    let attachments,
      total = 0;
    body.images = [];
    for (const ref of refs) {
      let url;
      if (ref.startsWith("attachment:")) {
        if (!attachments) {
          attachments = await loadAttachments();
        }
        url = attachments[Number(ref.split(":")[1]) - 1]?.url;
        if (!/^data:image\/(jpeg|png|webp);base64,/.test(url))
          throw new Error(
            "Не найдено вложение. Прикрепите PNG, JPEG или WebP к текущему сообщению.",
          );
      } else {
        const data = await fs.readFile(await workspaceFile(root, ref, false));
        const mime = /\.png$/i.test(ref)
          ? "png"
          : /\.webp$/i.test(ref)
            ? "webp"
            : "jpeg";
        url = "data:image/" + mime + ";base64," + data.toString("base64");
      }
      total += Buffer.byteLength(url.split(",")[1], "base64");
      if (total > maxSource)
        throw new Error("Общий размер исходников превышает 10 МиБ.");
      body.images.push(url);
    }
  }
  await ctx.metadata({
    title: (edit ? "Редактирование" : "Генерация") + " · " + output,
  });
  const response = await fetch(
    link.base + "/images/" + (edit ? "edits" : "generations"),
    {
      method: "POST",
      redirect: "error",
      signal: ctx.abort,
      headers: {
        Authorization: "Bearer " + link.key,
        ...(ctx.sessionID ? { "x-opencode-session": ctx.sessionID } : {}),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  const reply = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(
      reply?.error?.message ||
        "Relay отклонил запрос изображения (" + response.status + ").",
    );
  const encoded = reply?.data?.[0]?.b64_json;
  if (typeof encoded !== "string" || encoded.length > 32 * 1024 * 1024)
    throw new Error("Ожидался PNG от Relay.");
  const png = Buffer.from(encoded, "base64");
  if (
    png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
    png.subarray(-12).toString("hex") !== "0000000049454e44ae426082"
  )
    throw new Error("Relay вернул некорректный PNG.");
  ctx.abort.throwIfAborted();
  const dest = await workspaceFile(root, output, true);
  await fs.writeFile(dest, png, { flag: "wx" });
  return {
    title: "Codex · " + output,
    output: "PNG saved to " + output + " (" + png.length + " bytes).",
    metadata: { output, bytes: png.length },
  };
}
export function dotChannel({ states, toast, append, active }) {
  let connection,
    stopped = false;
  function incoming(evt) {
    if (evt.type === "ready") {
      for (const item of [...evt.notifications, ...evt.jobs]) incoming(item);
      return;
    }
    if (
      !/^ses_[\w-]{1,80}$/.test(evt.chat) ||
      !/^msg_[\w-]{1,80}$/.test(evt.turn)
    )
      return;
    if (active && !states.has(evt.chat) && active(evt))
      states.set(evt.chat, { turn: evt.turn });
    if (evt.type === "notification") {
      void append(evt).catch(() =>
        toast("Не удалось отобразить сообщение Dot.", "warning"),
      );
      return;
    }
    if (evt.type !== "job") return;
    const done = ["completed", "cancelled", "failed", "expired"].includes(
      evt.status,
    );
    if (!done && !states.has(evt.chat)) return;
    if (done) {
      if (evt.action) return;
      if (evt.status === "completed" || evt.status === "failed") {
        // Recover a finished turn after a dropped HTTP stream. The normal
        // reply has priority and is never echoed into a second Part.
        void append(
          {
            ...evt,
            text:
              (evt.notice ? evt.notice + "\n\n" : "") +
              (evt.status === "failed"
                ? "Dot не смог выполнить запрос. "
                : "") +
              (evt.text || ""),
          },
          true,
        ).catch(() => {});
      }
      if (states.get(evt.chat)?.turn === evt.turn) states.delete(evt.chat);
      return;
    }
    const state = states.get(evt.chat);
    if (state.turn !== evt.turn) return;
    if (evt.notice && state.notice !== evt.notice) {
      state.notice = evt.notice;
      void toast(evt.notice, "warning");
    }
    if (evt.reconnecting) {
      if (!state.reconnecting)
        void toast(
          "Связь с Dot прервалась. Relay сохраняет шаг и ждёт подключения.",
          "warning",
        );
      state.reconnecting = true;
      return;
    }
    if (state.reconnecting) {
      state.reconnecting = false;
      void toast("Связь с Dot восстановлена. Продолжаю с сохранённого шага.");
      state.last =
        evt.status === "running" ? evt.text || "Dot читает сообщение…" : "";
      return;
    }
    const message = evt.waiting
      ? "Dot занят. Жду своей очереди."
      : evt.status === "running"
        ? evt.text || "Dot читает сообщение…"
        : evt.status === "delivered"
          ? "Сообщение доставлено Dot."
          : "";
    if (message && state.last !== message) {
      state.last = message;
      void toast(message);
    }
  }

  function listen(provider) {
    const key = provider.options?.apiKey || provider.key;
    if (
      typeof key !== "string" ||
      !key.startsWith("rl_") ||
      !provider.options?.baseURL
    )
      return;
    const url = new URL(provider.options.baseURL);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return;
    if (
      url.protocol === "http:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
      return;
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = url.pathname.replace(/\/$/, "") + "/dots/ws";
    url.search = "";
    url.hash = "";
    if (connection?.url === url.href && connection.key === key) return;
    connection?.stop();
    let socket,
      retry,
      heartbeat,
      delay = 1000,
      closed = false,
      warned = false;
    connection = {
      url: url.href,
      key,
      stop() {
        closed = true;
        clearTimeout(retry);
        clearInterval(heartbeat);
        socket?.close();
      },
    };
    function open() {
      if (closed || stopped) return;
      try {
        socket = new WebSocket(url.href);
        socket.onopen = () => {
          socket.send(JSON.stringify({ type: "auth", key }));
          heartbeat = setInterval(() => {
            if (socket.readyState === 1) socket.send('{"type":"ping"}');
          }, 25000);
          heartbeat.unref?.();
        };
        socket.onmessage = ({ data }) => {
          try {
            const event = JSON.parse(data);
            if (event.type === "ready") {
              delay = 1000;
              warned = false;
            }
            incoming(event);
          } catch {}
        };
        socket.onerror = () => socket.close();
        socket.onclose = reconnect;
      } catch {
        reconnect();
      }
    }
    function reconnect() {
      clearInterval(heartbeat);
      if (closed || stopped) return;
      if (!warned) {
        warned = true;
        void toast(
          "Канал уведомлений недоступен. Пробую подключиться заново.",
          "warning",
        );
      }
      retry = setTimeout(open, delay);
      retry.unref?.();
      delay = Math.min(delay * 2, 30000);
    }
    open();
  }

  return {
    listen,
    stop() {
      stopped = true;
      connection?.stop();
      states.clear();
    },
  };
}

// Native permission.assert is absent in early 2.x. This one-shot dialog can
// satisfy an explicit "ask" only. A deny never reaches the UI.
const objectSchema = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const str = { type: "string" },
  bool = { type: "boolean" };
export const imageApproval = {
  id: "relay-approval",
  methods: {
    reply: {
      input: objectSchema({ id: str, allow: bool }),
      output: objectSchema({ accepted: bool }),
    },
  },
  events: {
    ask: {
      schema: objectSchema({
        sessionID: str,
        id: str,
        permission: str,
        path: str,
      }),
    },
  },
};

export const modelRpc = {
  id: "relay-models",
  methods: {
    refresh: {
      input: objectSchema({}),
      output: objectSchema({ ok: bool, count: { type: "integer" } }),
    },
  },
  events: {},
};
