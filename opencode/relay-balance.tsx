// Shared daily balance. Only the host-specific entry point supplies a connection.
import { createSignal, createEffect } from "solid-js";
import { modes, preferences } from "./relay-core.js";
import { relayMenu } from "./relay-menu.js";

const ru = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

function percentage(value) {
  if (value === null) return "∞";
  if (value > 0 && value < 0.1) return "<0,1%";
  if (value < 100 && value > 99.9) return ">99,9%";
  return percent.format(value) + "%";
}

function valid(q) {
  const number = (n) => Number.isFinite(n) && n >= 0;
  return (
    q &&
    number(q.limit) &&
    number(q.spent) &&
    number(q.reserved) &&
    number(q.reset_at) &&
    (q.limit === 0
      ? q.remaining === null && q.remaining_percent === null
      : number(q.remaining) &&
        number(q.remaining_percent) &&
        q.remaining_percent <= 100)
  );
}

export function relayLink(key, baseURL) {
  if (!/^rl_[\w-]{43}$/.test(key) || !baseURL) return null;
  const url = new URL(baseURL);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    )
  )
    return null;
  url.pathname = url.pathname.replace(/\/$/, "") + "/quota";
  return { url: url.href, key };
}

export function quotaWidget({
  connection,
  toast,
  colors,
  ready,
  session,
  select,
  alert,
  sync,
  inbox,
  width,
}) {
  const [prefs, setPrefs] = createSignal(preferences());
  const menu = relayMenu({
    connection,
    session,
    select,
    alert,
    sync,
    inbox,
    change: (p) => {
      setPrefs(p);
      schedule(0);
    },
  });
  let previous, activeChat;

  const [balance, setBalance] = createSignal(null);
  const [visible, setVisible] = createSignal(false);
  let timer,
    pending,
    request,
    disposed = false,
    reason = "Получаю остаток…";

  // One poller for both prompt slots. Never persist credentials or balance.
  function schedule(delay) {
    clearTimeout(timer);
    if (!disposed) timer = setTimeout(refresh, delay);
  }
  async function refresh() {
    if (disposed) return;
    clearTimeout(timer);
    if (request) {
      pending = true;
      return;
    }
    let delay = 30000;
    try {
      const chat = session();
      setPrefs(preferences());
      const link = connection();
      setVisible(Boolean(link));
      if (!link) {
        setBalance(null);
        reason = "Проверьте подключение Relay и адрес HTTPS.";
        delay = ready() ? 15000 : 1000;
        return;
      }
      request = new AbortController();
      const timeout = setTimeout(() => request?.abort(), 5000);
      let response, q;
      try {
        response = await fetch(link.url + "?view=summary", {
          redirect: "error",
          signal: request.signal,
          cache: "no-store",
          headers: {
            Authorization: "Bearer " + link.key,
            ...(chat ? { "x-opencode-session": chat } : {}),
          },
        });
        if (response.ok) q = await response.json();
      } finally {
        clearTimeout(timeout);
      }
      if (disposed) return;
      const now = connection();
      if (
        chat !== session() ||
        link.key !== now?.key ||
        link.url !== now?.url
      ) {
        setBalance(null);
        pending = true;
        return;
      }
      if (!valid(q)) {
        reason =
          response.status === 401
            ? "Проверьте ключ Relay."
            : response.status === 404
              ? "Обновите сервер Relay до версии 1.13.1 или новее."
              : "Не удалось получить остаток кредитов.";
        setBalance(null);
        return;
      }
      if (
        prefs().warn !== false &&
        q.limit &&
        previous != null &&
        [25, 10, 0].some((t) => previous > t && q.remaining_percent <= t)
      )
        toast({
          title: "Relay",
          message:
            "Осталось " +
            percentage(q.remaining_percent) +
            " дневного бюджета.",
          variant: "warning",
          duration: 4500,
        });
      previous = q.remaining_percent;
      setBalance(q);
      const reset = q.reset_at * 1000 - Date.now();
      if (reset > 0) delay = Math.min(delay, reset + 500);
    } catch {
      reason = "Сервер Relay недоступен.";
      setBalance(null);
    } finally {
      request = undefined;
      schedule(pending ? 250 : delay);
      pending = false;
    }
  }

  function details() {
    const q = balance();
    const reset =
      q &&
      new Date(q.reset_at * 1000).toLocaleTimeString("ru-RU", {
        hour: "2-digit",
        minute: "2-digit",
      });
    const limit =
      q &&
      (q.limit
        ? ru.format(q.remaining) + " из " + ru.format(q.limit) + " кр."
        : "Без ограничения");
    toast({
      title: "Relay · дневная квота",
      message: !q
        ? reason
        : limit +
          "\nПотрачено " +
          ru.format(q.spent) +
          " · в резерве " +
          ru.format(q.reserved) +
          "\nСброс в " +
          reset +
          " по местному времени",
      variant: q ? "info" : "warning",
      duration: 6500,
    });
    schedule(0);
  }
  function color() {
    const q = balance(),
      theme = colors();
    if (!q) return theme.textMuted;
    if (q.limit && q.remaining_percent <= 10) return theme.error;
    if (q.limit && q.remaining_percent <= 25) return theme.warning;
    return theme.success;
  }
  function label() {
    const q = balance();
    const p = prefs(),
      r = q?.last;
    const parts = [
      "Relay" +
        (p.percent !== false
          ? " · " + (q ? percentage(q.remaining_percent) : "—")
          : ""),
    ];
    const max = Math.max(22, Math.min(96, (width?.() || 120) - 63));
    const add = (t) => {
      if (parts.join(" │ ").length + t.length + 3 <= max) parts.push(t);
    };
    if (
      p.modeLabel !== false &&
      ((r?.mode && r.mode !== "direct") || (p.mode && p.mode !== "direct"))
    )
      add(modes[p.mode && p.mode !== "direct" ? p.mode : r?.mode] || "");
    if (p.last !== false && r)
      add(
        "Запрос " +
          (r.method === "estimate" ? "≈" : "") +
          (r.spent > 0 && r.spent < 0.01 ? "<0,01" : ru.format(r.spent)) +
          " кр.",
      );
    if (p.credits !== false && q?.remaining != null)
      add(ru.format(q.remaining) + " кр.");
    if (p.cacheShare !== false && r?.cached != null && r.tin > 0)
      add("Кеш " + Math.round((100 * r.cached) / r.tin) + "%");
    return parts.join(" │ ");
  }
  const indicator = () => (
    <box flexShrink={0}>
      {visible() && (
        <text fg={color()} onMouseDown={menu}>
          {label()}
        </text>
      )}
    </box>
  );
  createEffect(() => {
    const next = session();
    if (next !== activeChat) {
      activeChat = next;
      setBalance(null);
      schedule(150);
    }
  });
  schedule(200);
  return {
    indicator,
    menu,
    details,
    update: () => schedule(350),
    stop: () => {
      disposed = true;
      clearTimeout(timer);
      request?.abort();
    },
  };
}
