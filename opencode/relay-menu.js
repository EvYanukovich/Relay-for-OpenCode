import {
  preferences,
  preference,
  modes,
  version,
  shortRates,
  effortNames,
  effortKey,
} from "./relay-core.js";
const num = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 9 });
const n = (v) => (v == null ? "—" : num.format(v));
const yes = (v) => (v == null ? "не указано" : v ? "да" : "нет");
const when = (v) =>
  new Date(v * 1000).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
const credits = (v) => n(v) + " кр.";
const pct = (c, t) =>
  c != null && t > 0 ? Math.round((100 * c) / t) + "%" : "—";
const rateNames = {
  input: "Обычный ввод",
  cached: "Чтение кеша",
  cache_creation: "Запись кеша",
  cache_creation_1h: "Запись на 1 ч",
  cache_creation_12h: "Запись на 12 ч",
  output: "Ответ",
  reasoning: "Рассуждения",
};
const flags = {
  cache: "Стабилизация кеша",
  pin: "Привязка к аккаунту",
  tools: "Описания инструментов",
  context: "Сжатие контекста",
  dedup: "Повторные чтения",
  rtk: "Сокращение вывода",
};
const toggles = {
  percent: "Процент бюджета",
  credits: "Остаток в кредитах",
  last: "Цена запроса",
  cacheShare: "Доля кеша",
  modeLabel: "Режим",
  notify: "Уведомления Dot",
  warn: "Предупреждения о бюджете",
};
const mark = (m) => (m === "estimate" ? "≈ " : "");
const phase = (r) =>
  r.phase === "aux" ? " · служебный" : r.phase === "image" ? " · PNG" : "";
const unsupported =
  "Обновите сервер Relay до 1.15.0. На текущем сервере доступны баланс и список моделей.";
const row = (value, title, footer = "", description) => ({
  title,
  value,
  footer,
  description,
});
export function receiptText(r) {
  const names = {
    metered: "по счётчикам",
    free: "бесплатно",
    image: "операция Codex",
    failed: "без списания",
    estimate: "оценка расхода",
    pending: "выполняется",
    legacy: "архив",
  };
  return [
    r.model + " · " + modes[r.mode] + phase(r) + " · " + when(r.ts),
    ...(r.reasoning_effort ? ["Рассуждения GPT  " + (effortNames[r.reasoning_effort] || r.reasoning_effort)] : []),
    (r.code
      ? "HTTP " + r.code + " · " + n(r.duration) + " мс"
      : "Запрос в работе") +
      " · " +
      (names[r.method] || ""),
    r.code
      ? "Списано  " + mark(r.method) + credits(r.spent)
      : "В резерве  " + credits(r.held),
    ...(r.reported
      ? [
          "Ввод  " + n(r.tin) + "   Вывод  " + n(r.tout),
          "Кеш  " + n(r.cached) + "  ·  " + pct(r.cached, r.tin),
        ]
      : []),
    ...(r.first_ms != null ? ["Начало потока  " + r.first_ms + " мс"] : []),
    ...Object.entries(r.counts || {})
      .filter(([, v]) => v > 0)
      .map(
        ([k, v]) => rateNames[k] + "  " + n(v) + "  ·  " + credits(r.parts[k]),
      ),
    r.tier === "long" ? "Тариф длинного контекста" : "",
  ]
    .filter(Boolean)
    .join("\n");
}
export function tariffText(m) {
  if (!m.price) return unsupported;
  const p = m.price,
    policy = m.policy;
  if (m.dot)
    return "ChatGPT Dots · 0 кредитов Relay\nИнструменты и изображения поддерживаются.\nГенерация изображений расходует квоту Codex.";
  const rates = (r) =>
    Object.values(r || {}).length
      ? ["input", "cached", "output"].map((k) => n(r[k] * 1000)).join(" / ")
      : "—";
  const src = {
    manual: "ручной",
    exact: "каталог",
    reference: "справочный",
    family: "по семейству",
    fallback: "базовая оценка",
  };
  const s = m.stats;
  return [
    "Кредиты за 1 млн токенов · " + (src[p.source] || p.source),
    "Ввод / чтение кеша / вывод",
    rates(p.base),
    "Запись кеша  " +
      n(p.base.cache_creation * 1000) +
      "  ·  1 ч  " +
      n(p.base.cache_creation_1h * 1000),
    "Рассуждения  " + n(p.base.reasoning * 1000),
    p.write12h ? "Запись 12 ч  " + n(p.write12h.base * 1000) : "",
    p.long ? "Свыше " + n(p.threshold) + " токенов  " + rates(p.long) : "",
    m.fast ? "Fast  " + rates(m.fast) : "",
    p.factor > 1 ? "Пиковый тариф ×" + p.factor + " уже учтён" : "",
    "Активный аккаунт  " +
      yes(m.available) +
      "  ·  Автовыбор  " +
      yes(policy?.enabled),
    "Оценка  " +
      n(policy?.quality) +
      "/5  ·  Контекст  " +
      (policy?.context ? n(policy.context) : "не указан"),
    "Инструменты  " +
      yes(policy?.tools) +
      "  ·  Изображения  " +
      yes(policy?.vision),
    s
      ? "За 7 дней  " + n(s.n) + " успешных · в среднем " + n(s.avg_ms) + " мс"
      : "Нет успешных запросов ключа за 7 дней",
  ]
    .filter(Boolean)
    .join("\n");
}
export function relayMenu({
  select,
  alert,
  session,
  connection,
  sync,
  inbox,
  change,
}) {
  const save = (k, v) => change(preference(k, v));
  async function get(path, chat) {
    const link = connection();
    if (!link) throw Error("Проверьте настройки подключения Relay.");
    const r = await fetch(link.url.replace(/\/quota$/, "/" + path), {
      headers: {
        Authorization: "Bearer " + link.key,
        ...(chat ? { "x-opencode-session": chat } : {}),
      },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) throw Error("Relay · HTTP " + r.status);
    return await r.json();
  }
  async function history(chat, before) {
    const q = await get(
      "quota?view=history" + (before ? "&before=" + before : ""),
      chat,
    );
    if (!q.history) return alert("История", unsupported);
    const rows = q.history.map((r, i) =>
      row(
        i,
        "№" + r.id + " · " + r.model + phase(r),
        mark(r.method) + credits(r.spent),
        when(r.ts),
      ),
    );
    if (!rows.length) return alert("История", "Запросов пока нет.");
    if (q.more) rows.push(row("more", "Показать более ранние"));
    const index = await select(
      chat ? "Запросы этого диалога" : "Все запросы ключа",
      rows,
    );
    if (index === "more") return history(chat, q.history.at(-1).id);
    if (q.history[index])
      return alert(
        "Запрос №" + q.history[index].id,
        receiptText(q.history[index]),
      );
  }
  async function settings(opt, q) {
    for (;;) {
      const prefs = preferences();
      const options = Object.entries(opt ? flags : toggles).map(
        ([id, title]) => {
          const key = opt ? "opt_" + id : id;
          return row(
            key,
            title,
            opt && !q.flags[id]
              ? "Выкл. на сервере"
              : prefs[key] === false
                ? "Выкл."
                : "Вкл.",
          );
        },
      );
      const key = await select(
        opt ? "Оптимизация · обычные модели" : "Строка состояния и уведомления",
        options,
      );
      if (!key) return;
      if (opt && !q.flags[key.slice(4)])
        return alert("Relay", "Эта функция отключена администратором.");
      save(key, prefs[key] === false);
    }
  }
  return async function menu() {
    try {
      const chat = session();
      const [q, models] = await Promise.all([
        get("quota?view=summary", chat),
        get("models?view=tariffs"),
      ]);
      const prefs = preferences();
      const mode = prefs.mode || "direct";
      const gpt = models.data.filter(m => !m.dot && Array.isArray(m.reasoning_efforts) &&
        m.reasoning_efforts.some(v => Object.hasOwn(effortNames, v)));
      const base = connection().url.replace(/\/quota$/, "");
      const levelOf = m => prefs[effortKey(base, m.id)] || "default";
      const selected = await select(
        "Relay  ·  " + (q.limit ? credits(q.remaining) : "∞"),
        [
          row(
            "balance",
            "Мой баланс",
            q.limit ? Math.round(q.remaining_percent * 10) / 10 + "%" : "∞",
          ),
          row(
            "request",
            "Последний запрос",
            q.last ? mark(q.last.method) + credits(q.last.spent) : "—",
          ),
          row("models", "Модели и тарифы", String(models.data.length)),
          row("mode", "Режим выбора модели", modes[mode]),
          ...(gpt.length ? [row("effort", "Уровень рассуждений GPT",
            mode !== "direct" ? "Для ручного выбора" :
            gpt.length === 1 ? effortNames[levelOf(gpt[0])] : "По моделям")] : []),
          ...(chat
            ? [
                row(
                  "chat",
                  "Текущий диалог",
                  q.chat ? credits(q.chat.total) : "—",
                ),
              ]
            : []),
          row("history", "История запросов"),
          row("active", "Активные запросы", String(q.active?.length ?? "—")),
          row("inbox", "Сообщения Dot"),
          row("options", "Строка и уведомления"),
          row("opt", "Оптимизация"),
          row("sync", "Синхронизировать модели"),
          row("info", "Подключение и версии", "● В сети"),
          row("updates", "Проверить обновления плагина", version),
        ],
      );
      if (!selected) return;
      if (selected === "options") return await settings(false, q);
      if (selected === "sync") return sync();
      if (selected === "inbox") return inbox();
      if (selected === "updates")
        return alert(
          "Плагин Relay",
          "Установлен  " +
            version +
            "\n" +
            (!q.client_version
              ? "Сервер не сообщает версию клиентского комплекта."
              : q.client_version === version
                ? "Версия совпадает с комплектом сервера."
                : "Комплект сервера  " +
                  q.client_version +
                  (version.localeCompare(q.client_version, "en", { numeric: true }) > 0
                    ? "\nУстановленный плагин новее комплекта на сервере."
                    : "\nПолучите актуальный архив у администратора.")),
        );
      if (selected === "info")
        return alert(
          "Подключение",
          [
            new URL(connection().url).origin,
            "Плагин  " + version,
            "Сервер  " + (q.version || "версия не сообщается"),
            "Генерация изображений  " + yes(q.images),
            q.version ? "Версия интерфейса поддерживается" : unsupported,
          ].join("\n"),
        );
      if (selected === "balance") {
        return alert(
          "Дневной бюджет",
          [
            q.limit
              ? "Осталось  " + credits(q.remaining) + " из " + n(q.limit)
              : "Без ограничения",
            "Потрачено  " + credits(q.spent),
            "Зарезервировано  " + credits(q.reserved),
            "Сброс  " + when(q.reset_at) + "  ·  местное время",
            ...(q.chat
              ? [
                  "Диалог  " +
                    credits(q.chat.total) +
                    "  ·  " +
                    q.chat.n +
                    " запросов",
                  "Ввод  " + n(q.chat.tin) + "  ·  Вывод  " + n(q.chat.tout),
                  "Кеш  " +
                    n(q.chat.cached) +
                    "  ·  " +
                    pct(q.chat.cached, q.chat.measured),
                ]
              : []),
          ].join("\n"),
        );
      }
      if (selected === "models") {
        const entries = models.data;
        if (!entries.length) return alert("Модели", "Нет доступных моделей.");
        const id = await select(
          "Ввод / кеш / вывод · кр. за млн",
          entries.map((m, i) =>
            row(
              i,
              m.id,
              shortRates(m) || "—",
              m.available === false ? "Нет аккаунта" : "",
            ),
          ),
        );
        if (entries[id]) return alert(entries[id].id, tariffText(entries[id]));
        return;
      }
      if (selected === "effort") {
        const id = gpt.length === 1 ? "0" : await select(
          "Рассуждения GPT · модель",
          gpt.map((m,i) => row(String(i), m.id, effortNames[levelOf(m)])),
        );
        const m = gpt[id];
        if (!m) return;
        const hints = {default:"Решает провайдер",low:"Быстрые ответы",medium:"Баланс",
          high:"Сложные задачи",xhigh:"Глубокий анализ",max:"Максимальная глубина",ultra:"Длительная работа"};
        const choice = await select(m.id + " · рассуждения",
          ["default", ...m.reasoning_efforts].filter(v => Object.hasOwn(effortNames,v))
            .map(v => row(v, effortNames[v], hints[v])), levelOf(m));
        if (!choice || !Object.hasOwn(effortNames,choice)) return;
        save(effortKey(base,m.id), choice);
        return alert(m.id + " · " + effortNames[choice],
          "Для новых запросов этой модели в OpenCode 1.x и 2.x. Чем глубже рассуждения, тем дольше может идти ответ и выше расход кредитов." +
          (mode !== "direct" ? " Сейчас включён автовыбор. Для применения выберите «Режим выбора модели → Вручную»." : ""));
      }
      if (selected === "mode") {
        const choice = await select(
          "Режим · для обычных моделей Relay",
          [
            row("direct", "Вручную", "Выбранная модель"),
            row("eco", "Eco", "Ниже расходы"),
            row("auto", "Auto", "Баланс"),
            row("max", "Max", "Приоритет качества"),
          ],
          mode,
        );
        if (!choice) return;
        if (
          choice !== "direct" &&
          !Object.values(models.profiles || {}).includes(choice)
        )
          return alert(
            "Режим",
            q.version ? "Нет подходящих активных маршрутов." : unsupported,
          );
        save("mode", choice);
        return alert(
          "Relay · " + modes[choice],
          choice === "direct"
            ? "Используется выбранная модель."
            : "Применяется ко всем обычным моделям Relay в обеих версиях OpenCode на этом компьютере. Dot и явно выбранные режимы остаются без изменений.",
        );
      }
      if (!q.version) return alert("Relay", unsupported);
      if (selected === "opt") return await settings(true, q);
      if (selected === "chat" || selected === "history")
        return await history(selected === "chat" ? chat : null);
      if (selected === "request")
        return q.last
          ? alert("Запрос №" + q.last.id, receiptText(q.last))
          : alert("Relay", "Завершённых запросов пока нет.");
      if (selected === "active") {
        if (!q.active.length) return alert("Relay", "Активных запросов нет.");
        const i = await select(
          "Активные запросы",
          q.active.map((r, i) =>
            row(i, "№" + r.id + " · " + r.model, credits(r.held)),
          ),
        );
        if (q.active[i])
          return alert("Запрос №" + q.active[i].id, receiptText(q.active[i]));
      }
    } catch {
      return alert(
        "Relay",
        "Не удалось загрузить данные. Проверьте адрес, ключ, соединение и права на запись настроек.",
      );
    }
  };
}
