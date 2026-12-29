"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { Writable } = require("node:stream");
const readline = require("node:readline/promises");
const { parseArgs } = require("node:util");
const jsonc = require("jsonc-parser/lib/esm/main.js");
const files = PLUGIN_DATA;
const version = JSON.parse(files["relay-v1/package.json"]).version;
const { stdin, stdout, env } = process;
const home = os.homedir();
const cfg = path.join(
  env.XDG_CONFIG_HOME || path.join(home, ".config"),
  "opencode",
);
const data = path.join(
  env.XDG_DATA_HOME || path.join(home, ".local", "share"),
  "opencode",
);
const log = console.log;
class Problem extends Error {}
function check(ok, text) {
  if (!ok) throw new Problem(text);
}
const object = (value) =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));
const plain = (s) => s.replace(/^\uFEFF/, "");
const full = (p) => path.resolve(p).replaceAll("\\", "/");
const same = (a, b) =>
  process.platform === "win32"
    ? full(a).toLowerCase() === full(b).toLowerCase()
    : full(a) === full(b);
function read(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  check(
    stat.isFile() && stat.size < 16 * 1024 * 1024,
    "Проверьте файл (ссылка, размер или тип) " + file,
  );
  return fs.readFileSync(file, "utf8");
}
class Changes {
  items = new Map();
  stage(file, next, before = read(file)) {
    if (before === next) return;
    check(!this.items.has(file), "Конфликт путей " + file);
    this.items.set(file, { next, before });
  }
  commit() {
    if (!this.items.size) {
      log("Все файлы уже актуальны.");
      return;
    }
    const folder = path.join(
      data,
      "relay-backups",
      new Date().toISOString().replaceAll(":", "-") +
        "-" +
        randomUUID().slice(0, 8),
    );
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const manifest = [];
    for (const [file, { before }] of this.items) {
      const backup =
        before === null ? null : manifest.length + "-" + path.basename(file);
      if (backup)
        fs.writeFileSync(path.join(folder, backup), before, {
          flag: "wx",
          mode: 0o600,
        });
      manifest.push({ file, backup });
    }
    fs.writeFileSync(
      path.join(folder, "manifest.json"),
      JSON.stringify(manifest, null, 2),
      { flag: "wx", mode: 0o600 },
    );
    log(
      "Резервная копия (может содержать ключи, не передавайте её другим)\n" +
        folder,
    );
    const done = [];
    try {
      for (const [file, { next, before }] of this.items) {
        check(
          read(file) === before,
          "Настройки изменились во время установки. Закройте OpenCode и повторите.",
        );
        write(file, next);
        done.push(file);
      }
    } catch (e) {
      let failed = false;
      for (const file of done.reverse()) {
        const { before, next } = this.items.get(file);
        try {
          if (read(file) !== next) failed = true;
          else write(file, before);
        } catch {
          failed = true;
        }
      }
      check(
        !failed,
        "Не все файлы удалось восстановить. Проверьте резервную копию.",
      );
      log("Изменения отменены.");
      throw e;
    }
  }
}
function write(file, next) {
  if (next === null) {
    fs.unlinkSync(file);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + ".relay-" + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, next, { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
class Config {
  constructor(file, strict = false) {
    this.file = file;
    this.before = read(file);
    this.text = plain(this.before || "{}\n");
    this.strict = strict;
    this.parse();
  }
  parse() {
    const errors = [];
    if (this.strict) {
      try {
        this.value = JSON.parse(this.text);
      } catch {
        errors.push({});
      }
    } else {
      this.value = jsonc.parse(this.text, errors, { allowTrailingComma: true });
    }
    check(
      !errors.length && object(this.value),
      "Проверьте синтаксис " + this.file,
    );
  }
  set(keys, value) {
    if (
      JSON.stringify(keys.reduce((v, k) => v?.[k], this.value)) ===
      JSON.stringify(value)
    )
      return;
    const edits = jsonc.modify(this.text, keys, value, {
      formattingOptions: {
        insertSpaces: !this.text.includes("\n\t"),
        tabSize: 2,
        eol: this.text.includes("\r\n") ? "\r\n" : "\n",
      },
    });
    this.text = jsonc.applyEdits(this.text, edits);
    this.parse();
  }
  plugin(field, target, legacy = []) {
    const from = path.dirname(this.file);
    const spec = same(from, cfg) ? "./" + target : full(path.join(cfg, target));
    const list = this.value[field] ?? [];
    check(Array.isArray(list), "Ожидался массив " + field + " в " + this.file);
    let found = false;
    const next = [];
    for (const item of list) {
      const id = Array.isArray(item) ? item[0] : item;
      if (
        typeof id !== "string" ||
        ![target, ...legacy].some((p) =>
          same(path.resolve(from, id), path.join(cfg, p)),
        )
      ) {
        next.push(item);
        continue;
      }
      if (!found)
        next.push(Array.isArray(item) ? [spec, ...item.slice(1)] : spec);
      found = true;
    }
    if (!found) next.push(spec);
    if (!found && this.value[field]) this.set([field, -1], spec);
    else this.set([field], next);
  }
  save(changes) {
    if (plain(this.before ?? "") !== this.text)
      changes.stage(this.file, this.text, this.before);
  }
}
function normalize(input) {
  let url;
  try {
    url = new URL(input.trim());
  } catch {}
  check(
    url &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))),
    "Введите HTTPS-адрес без логина, пароля и параметров. HTTP разрешён только для localhost.",
  );
  url.pathname = url.pathname.replace(/\/+$/, "");
  if (!url.pathname.endsWith("/v1"))
    url.pathname = url.pathname.replace(/\/+$/, "") + "/v1";
  return url.href;
}
async function verify(url, key) {
  let r;
  try {
    r = await fetch(url + "/models", {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: "Bearer " + key },
    });
  } catch {
    throw new Problem(
      "Не удалось подключиться. Проверьте адрес, сеть и сертификат.",
    );
  }
  check(
    r.status !== 401 && r.status !== 403,
    "Relay отклонил ключ. Проверьте ключ и разрешения.",
  );
  check(
    r.ok,
    "Relay вернул HTTP " +
      r.status +
      ". Проверьте адрес. Переходы по перенаправлениям запрещены.",
  );
  const result = await r.json().catch(() => null);
  check(
    Array.isArray(result?.data) &&
      result.data.every((m) => typeof m?.id === "string"),
    "Сервер не вернул каталог моделей Relay.",
  );
  log(
    result.data.length
      ? "Подключение подтверждено. Моделей · " + result.data.length
      : "Ключ принят. Для него пока нет доступных моделей.",
  );
}
function choose(name, def) {
  const matches = [".jsonc", ".json"]
    .map((s) => path.join(cfg, name + s))
    .filter((f) => fs.existsSync(f));
  check(
    matches.length < 2,
    "Найдены оба файла " +
      name +
      ".json и " +
      name +
      ".jsonc. Укажите один активный файл настроек.",
  );
  return matches[0] || path.join(cfg, name + def);
}
function configure(changes, major, url, custom, keepEnv) {
  const first = major !== "2",
    second = major !== "1";
  const standard = !first && custom ? null : choose("opencode", ".jsonc");
  const docs = new Map();
  function doc(file) {
    if (!docs.has(file)) docs.set(file, new Config(file));
    return docs.get(file);
  }
  if (first) {
    const settings = doc(standard),
      conf = settings.value;
    const p = conf.provider?.relay;
    check(
      !conf.provider || object(conf.provider),
      "Проверьте provider в " + standard,
    );
    check(
      p === undefined ||
        (object(p) &&
          (!p.options || object(p.options)) &&
          (!p.models || object(p.models))),
      "Проверьте provider.relay в " + standard,
    );
    check(
      !p?.options?.apiKey || p.options.apiKey === "{env:RELAY_KEY}",
      "Удалите старый provider.relay.options.apiKey из " +
        standard +
        " перед установкой.",
    );
    check(
      !p?.npm || p.npm === "@ai-sdk/openai-compatible",
      "Имя relay занято другим провайдером в " + standard,
    );
    check(
      !conf.disabled_providers?.includes("relay"),
      "Relay отключён в disabled_providers. Сначала разрешите его вручную.",
    );
    if (
      Array.isArray(conf.enabled_providers) &&
      !conf.enabled_providers.includes("relay")
    )
      settings.set(["enabled_providers", -1], "relay");
    settings.plugin("plugin", "relay-v1", [
      "relay-v1/relay-dots.js",
      "relay-dots.js",
      "plugins/relay-dots.js",
      "plugin/relay-dots.js",
    ]);
    const set = (key, v) => settings.set(["provider", "relay", ...key], v);
    set(["npm"], "@ai-sdk/openai-compatible");
    if (!p?.name) set(["name"], "Relay");
    set(["options", "baseURL"], url);
    if (keepEnv) set(["options", "apiKey"], "{env:RELAY_KEY}");
    else if (p?.options?.apiKey) set(["options", "apiKey"], undefined);
    if (!p?.models) set(["models"], {});
    doc(choose("tui", ".json")).plugin("plugin", "relay-quota.tsx");
  }
  if (second) {
    const target = custom || standard;
    check(
      !custom || (fs.existsSync(target) && /\.jsonc?$/i.test(target)),
      "Укажите существующий файл настроек OpenCode 2.x (.json или .jsonc).",
    );
    doc(target).plugin("plugins", "relay-v2", ["relay-v2/server.ts"]);
    doc(path.join(cfg, "cli.json")).plugin("plugins", "relay-quota-v2", [
      "relay-quota-v2/tui.tsx",
    ]);
  }
  for (const d of docs.values()) d.save(changes);
  for (const [name, text] of Object.entries(files)) {
    if (!first && /^relay-(v1\/|dots\.js|quota\.tsx)/.test(name)) continue;
    if (!second && /^relay-(v2|quota-v2)\//.test(name)) continue;
    const target = path.join(cfg, name);
    if (name.includes("/"))
      check(
        !fs
          .lstatSync(path.dirname(target), { throwIfNoEntry: false })
          ?.isSymbolicLink(),
        "Папка плагина является ссылкой " + target,
      );
    changes.stage(target, text);
  }
  for (const dir of ["plugins", "plugin"]) {
    const legacy = path.join(cfg, dir, "relay-dots.js"),
      old = read(legacy);
    if (old === null) continue;
    check(
      !fs.lstatSync(path.dirname(legacy)).isSymbolicLink() &&
        /RelayDots|relaydot_|Relay OpenCode/.test(old),
      "Проверьте старый плагин " + legacy,
    );
    changes.stage(legacy, null, old);
  }
}

async function ask(question, secret = false) {
  check(
    stdin.isTTY && stdout.isTTY,
    "Запустите установщик в интерактивном терминале.",
  );
  const output = secret
    ? new Writable({
        write(chunk, enc, done) {
          done();
        },
      })
    : stdout;
  if (secret) stdout.write(question);
  const input = readline.createInterface({
    input: stdin,
    output,
    terminal: true,
    historySize: 0,
  });
  input.once("SIGINT", () => {
    input.close();
    process.exitCode = 130;
  });
  try {
    return (await input.question(secret ? "" : question)).trim();
  } finally {
    input.close();
    if (secret) stdout.write("\n");
  }
}
async function fromPipe() {
  check(!stdin.isTTY, "Для ручного ввода запустите без --key-stdin.");
  let key = "";
  for await (const chunk of stdin) {
    key += chunk;
    check(key.length < 256, "Некорректный ключ.");
  }
  return key.trim();
}
async function main() {
  check(
    Number(process.versions.node.split(".")[0]) >= 18,
    "Нужен Node.js 18 или новее.",
  );
  process.umask(0o077);
  let flags;
  try {
    flags = parseArgs({
      options: {
        major: { type: "string" },
        url: { type: "string" },
        "config-v2": { type: "string" },
        "key-stdin": { type: "boolean" },
        update: { type: "boolean" },
        help: { type: "boolean" },
      },
    }).values;
  } catch {
    throw new Problem("Неизвестный параметр. Справка: --help");
  }
  log("\nRelay для OpenCode · " + version);
  if (flags.help) {
    log(
      "node relay-setup.cjs [--major 1|2|both] [--url https://host/v1] [--config-v2 путь] [--key-stdin | --update]",
    );
    log(
      "--update обновляет файлы существующего подключения без сетевых запросов и смены ключа.",
    );
    return;
  }
  check(
    !flags.update || (!flags.url && !flags["key-stdin"]),
    "Для --update не указывайте адрес и ключ.",
  );
  check(
    path.isAbsolute(cfg) && path.isAbsolute(data),
    "XDG_CONFIG_HOME и XDG_DATA_HOME должны быть абсолютными путями.",
  );
  const quota = new Config(path.join(cfg, "relay-quota.json"), true);
  const old = quota.value;
  let previous = "";
  if (old.baseURL) {
    try {
      previous = normalize(old.baseURL);
    } catch (e) {
      if (flags.update) throw e;
      log("Старый адрес некорректен. Укажите адрес заново.");
    }
  }
  const installed1 = fs.existsSync(path.join(cfg, "relay-v1", "relay-dots.js"));
  const installed2 = fs.existsSync(path.join(cfg, "relay-v2", "server.ts"));
  const guess =
    installed1 && installed2
      ? "both"
      : installed2
        ? "2"
        : installed1
          ? "1"
          : "both";
  const interactive = !flags["key-stdin"] && !flags.update;
  log("Закройте OpenCode перед установкой.\nНастройки · " + cfg);
  const major = (
    flags.major ||
    (interactive &&
      (await ask("Версия OpenCode (1 / 2 / both — обе) [" + guess + "] "))) ||
    guess
  )
    .toLowerCase()
    .replace(/\.x$/, "");
  check(["1", "2", "both"].includes(major), "Укажите 1, 2 или both.");
  let custom = flags["config-v2"];
  if (major !== "1" && !custom) {
    const candidate = path.join(
      home,
      "Documents",
      "OpenCode",
      "opencode-v2.jsonc",
    );
    if (interactive && (env.OPENCODE_CONFIG || fs.existsSync(candidate))) {
      const hint = env.OPENCODE_CONFIG || candidate;
      const response = await ask(
        "Отдельный конфиг 2.x [" + hint + "] (минус для стандартного) ",
      );
      custom = response === "-" ? null : response || hint;
    } else if (flags.update && fs.existsSync(candidate)) {
      throw new Problem("Укажите отдельный конфиг 2.x через --config-v2.");
    } else if (env.OPENCODE_CONFIG && !interactive) {
      throw new Problem(
        "Задан OPENCODE_CONFIG. Уточните путь через --config-v2.",
      );
    }
  }
  if (custom) {
    check(major !== "1", "--config-v2 применяется только для OpenCode 2.x.");
    custom = path.resolve(custom);
    log("Конфигурация 2.x · " + custom);
  }
  const answer =
    flags.url ||
    (interactive &&
      (await ask(
        "Адрес Relay" +
          (previous ? " [" + previous + "]" : " (https://…)") +
          " ",
      ))) ||
    previous;
  check(answer, "Укажите адрес Relay.");
  const url = normalize(answer);
  if (major === "1" && installed2 && previous && url !== previous)
    log("Обе версии будут использовать новый адрес Relay.");
  if (
    major === "2" &&
    url !== previous &&
    (installed1 ||
      ["opencode.json", "opencode.jsonc"].some((name) => {
        const f = path.join(cfg, name);
        return fs.existsSync(f) && new Config(f).value.provider?.relay;
      }))
  )
    throw new Problem(
      "Ключ общий для 1.x и 2.x. Для смены адреса выберите both.",
    );
  const changes = new Changes();
  configure(changes, major, url, custom, flags.update && old.auth === "env");
  if (flags.update) {
    check(
      ["opencode-v1", "env"].includes(old.auth),
      "Сначала выполните обычную установку.",
    );
  } else {
    const auth = new Config(path.join(data, "auth.json"), true);
    const saved =
      previous === url &&
      old.auth === "opencode-v1" &&
      auth.value.relay?.type === "api" &&
      auth.value.relay.key;
    log("Проверка доступа · " + url + "/models");
    const entered = flags["key-stdin"]
      ? await fromPipe()
      : await ask(
          "Ключ Relay (ввод скрыт" +
            (saved ? ", Enter — сохранить текущий" : "") +
            ") ",
          true,
        );
    const key = entered || (!flags["key-stdin"] && saved);
    check(
      typeof key === "string" && /^rl_[\w-]{43}$/.test(key),
      "Проверьте персональный ключ Relay (rl_…).",
    );
    await verify(url, key);
    if (auth.value.relay?.key !== key || auth.value.relay?.type !== "api") {
      auth.set(["relay"], { type: "api", key });
      auth.save(changes);
    }
    quota.set(["baseURL"], url);
    quota.set(["auth"], "opencode-v1");
    quota.save(changes);
  }
  changes.commit();
  log(
    "\nГотово. Перезапустите OpenCode. Откройте /models → Relay и /relay для проверки.",
  );
  if (major !== "1")
    log("Если OpenCode 2.x использует фоновый сервис, перезапустите и его.");
}
main().catch((e) => {
  console.error(
    "\nОшибка. " +
      (e instanceof Problem
        ? e.message
        : "Установка прервана. Проверьте права и доступность файлов. " +
          (e.code || "")),
  );
  process.exitCode = 1;
});
