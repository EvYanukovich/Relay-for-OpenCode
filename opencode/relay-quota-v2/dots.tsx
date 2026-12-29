import { createMemo, createSignal } from "solid-js";
import { dotChannel, userLink, preferences } from "../relay-core.js";

import { BoxRenderable, TextRenderable } from "@opentui/core";
import { createHash } from "node:crypto";

type Note = {
  id: string;
  chat: string;
  turn: string;
  after: string;
  text: string;
  created: number;
  order: number;
  agent: string;
  inline: boolean;
  unread?: boolean;
};

// Use only plugin-owned renderables. Never create a synthetic prompt, mutate
// session messages, or send an unsolicited notification back to a model.
function dotRows(ctx) {
  const renderer = ctx.renderer;
  const mounted = new Map<string, BoxRenderable>();
  const children = (node) => node?.getChildren?.() || [];
  function timeline(node, anchor, depth = 0) {
    if (!node || depth > 16 || node.isDestroyed) return;
    if (node.id?.startsWith("scrollbox-"))
      return children(node).some((c) => c.id === anchor) ? node : undefined;
    for (const child of children(node)) {
      const match = timeline(child, anchor, depth + 1);
      if (match) return match;
    }
  }
  function block(item: Note) {
    const dark = ctx.themeMode === "dark";
    const text = dark ? "#e4e4e4" : "#232323";
    const muted = dark ? "#949494" : "#656565";
    const row = new BoxRenderable(renderer, {
      id:
        "relay-dot-" +
        createHash("sha256").update(item.id).digest("hex").slice(0, 24),
      marginTop: 1,
      paddingLeft: 3,
      flexDirection: "column",
      gap: 1,
      flexShrink: 0,
    });
    row.add(
      new TextRenderable(renderer, {
        content: item.text,
        fg: text,
        wrapMode: "word",
      }),
    );
    const byline = new BoxRenderable(renderer, {
      flexDirection: "row",
      flexShrink: 0,
    });
    byline.add(
      new TextRenderable(renderer, {
        content: item.agent,
        fg: dark ? "#63a9ff" : "#216ab4",
      }),
    );
    const time = new Date(item.created).toLocaleTimeString("ru-RU", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    byline.add(
      new TextRenderable(renderer, {
        content: " · ChatGPT Dot · " + time,
        fg: muted,
      }),
    );
    row.add(byline);
    return row;
  }
  function remove(id) {
    const row = mounted.get(id);
    mounted.delete(id);
    if (row && !row.isDestroyed) row.destroyRecursively();
  }
  function clear() {
    for (const id of mounted.keys()) remove(id);
  }
  function paint(notes: Note[]) {
    const keep = new Set(notes.map((n) => n.id));
    for (const id of mounted.keys()) if (!keep.has(id)) remove(id);
    if (!notes.length) return [];
    const scroll = timeline(renderer.root, notes.at(-1).after);
    if (!scroll) {
      clear();
      return notes;
    }
    const rows = children(scroll);
    const anchors = new Set(rows.map((node) => node.id));
    // The host may move its own rows ahead of ours on a new turn.
    // Reconcile anchors rather than letting an old notification drift down.
    const parent = new Map();
    let previous;
    for (const row of rows) {
      if (row.id?.startsWith("msg_")) previous = row.id;
      if (row.id?.startsWith("relay-dot-")) parent.set(row, previous);
    }
    const rebuild = new Set<string>();
    for (const note of notes) {
      if (parent.get(mounted.get(note.id)) !== note.after) {
        if (mounted.has(note.id)) rebuild.add(note.after);
      }
    }
    for (const note of notes) if (rebuild.has(note.after)) remove(note.id);
    const fallback: Note[] = [];
    // A native idle footer follows the assistant. Insert below that footer
    // and before the next genuine message, even after tab changes or reload.
    for (const note of notes) {
      if (!anchors.has(note.after)) {
        remove(note.id);
        continue;
      }
      const existing = mounted.get(note.id);
      if (
        existing &&
        !existing.isDestroyed &&
        parent.get(existing) === note.after
      )
        continue;
      remove(note.id);
      let row;
      try {
        row = block(note);
        const list = children(scroll);
        const start = list.findIndex((v) => v.id === note.after);
        const next = list.findIndex(
          (c, i) =>
            i > start &&
            (c.id?.startsWith("msg_") || c.id?.startsWith("slot-layout-")),
        );
        scroll.add(row, next === -1 ? undefined : next);
        mounted.set(note.id, row);
      } catch {
        row?.destroyRecursively();
        fallback.push(note);
      }
    }
    return fallback;
  }
  function jump(note: Note) {
    const row = mounted.get(note.id);
    if (!row || row.isDestroyed || row.height < 1) return false;
    const scroll = timeline(renderer.root, note.after);
    if (!scroll || !children(scroll).includes(row)) return false;
    // scrollIntoView would stop at the nearest edge, hiding the beginning
    // of long notifications. Align the first line with the viewport instead.
    const delta = row.y - (scroll.viewport?.y ?? scroll.y);
    if (!Number.isFinite(delta) || typeof scroll.scrollTo !== "function")
      return false;
    scroll.scrollTo(Math.max(0, scroll.scrollTop + delta));
    row.backgroundColor = ctx.themeMode === "dark" ? "#18344c" : "#d9efff";
    const timer = setTimeout(() => {
      if (!row.isDestroyed) row.backgroundColor = "transparent";
    }, 1700);
    timer.unref?.();
    return true;
  }
  return { paint, clear, jump };
}

export function dotInbox(ctx) {
  const [inbox, setInbox] = createSignal<Note[]>([]);
  const [fallback, setFallback] = createSignal<Note[]>([]);
  const [unread, setUnread] = createSignal<Note[]>([]);
  const [notify, setNotify] = createSignal(preferences().notify !== false);
  const rows = dotRows(ctx);
  const [history, change] = ctx.storage.store("dot-history", {
    initial: { chats: {} as Record<string, Note[]> },
  });
  const [scope, setScope] = createSignal("");
  const storageKey = (chat) => scope() + ":" + chat;
  // Only collect unread references for this Relay endpoint and key.
  // Avoid rescanning every saved chat on the half-second layout timer.
  const pendingNotes = createMemo(() => {
    const prefix = scope() + ":";
    const items = new Map<string, Note>();
    for (const note of inbox()) if (note.unread) items.set(note.id, note);
    for (const key of Object.keys(history.chats)) {
      if (!key.startsWith(prefix)) continue;
      for (const note of history.chats[key]) {
        if (note.unread) items.set(note.id, note);
        else items.delete(note.id);
      }
    }
    return [...items.values()].sort((a, b) => a.order - b.order);
  });
  function messages(chat) {
    if (!scope() || !chat) return [];
    const items = new Map<string, Note>();
    for (const n of inbox()) if (n.chat === chat) items.set(n.id, n);
    for (const n of history.chats[storageKey(chat)] || []) items.set(n.id, n);
    return [...items.values()].sort((a, b) => a.order - b.order);
  }
  function draw() {
    if (disposed) return;
    const chat = ctx.ui.router.current().sessionID;
    const list = messages(chat).filter((n) => !n.inline);
    const alerts = pendingNotes().filter((n) => {
      if (dismissed.has(n.id) || n.inline) return false;
      const session = sessions.get(n.chat);
      return session && !session.time?.archived;
    });
    if (
      alerts.length !== unread().length ||
      alerts.some((n, i) => n.id !== unread()[i]?.id)
    )
      setUnread(alerts);
    let next;
    try {
      next = rows.paint(list);
    } catch {
      next = list;
    }
    if (
      fallback().length !== next.length ||
      next.some((n, i) => n.id !== fallback()[i]?.id)
    )
      setFallback(next);
  }
  const dismissed = new Set<string>();
  function acknowledge(note: Note) {
    const key = storageKey(note.chat);
    dismissed.add(note.id);
    setUnread((items) => items.filter((n) => n.id !== note.id));
    setInbox((items) =>
      items.map((n) => (n.id === note.id ? { ...n, unread: false } : n)),
    );
    void change((draft) => {
      const row = draft.chats[key]?.find((n) => n.id === note.id);
      if (row) row.unread = false;
    })
      .then(() => dismissed.delete(note.id))
      .catch(() =>
        toast(
          "Не удалось сохранить отметку о прочтении.",
          "warning",
          note.chat,
        ),
      );
  }
  const [opening, setOpening] = createSignal(false);
  async function visit(note: Note, scroll = true) {
    if (
      !note ||
      disposed ||
      opening() ||
      !notify() ||
      !unread().some((n) => n.id === note.id)
    )
      return;
    if (!scroll) return acknowledge(note);
    const target = note.chat;
    const origin = ctx.ui.router.current().sessionID;
    const key = scope();
    const valid = () =>
      !disposed &&
      key === scope() &&
      sessions.get(target) &&
      unread().some((n) => n.id === note.id);
    const active = () => ctx.ui.router.current().sessionID;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    setOpening(true);
    try {
      if (!valid()) return;
      if (origin !== target) {
        // Use the host's own session switch to preserve drafts and active tasks.
        if (!ctx.ui.tabs?.focus(target))
          ctx.ui.router.navigate({ type: "session", sessionID: target });
        for (let i = 0; i < 60 && active() !== target; i++) {
          if (!valid() || (active() && active() !== origin)) return;
          await pause(50);
        }
        if (!valid()) return;
        if (active() !== target) throw new Error("session");
        if (!sessions.message.get(target, note.after))
          void sessions.message.sync(target).catch(() => {});
      }
      // A focused tab may not have laid out the transcript yet. Never scroll
      // another tab if the user moved on while this one was opening.
      for (let i = 0; i < 50; i++) {
        if (!valid() || active() !== target) return;
        draw();
        if (i || origin === target) {
          if (rows.jump(note)) {
            acknowledge(note);
            return;
          }
        }
        await pause(60);
      }
      if (!valid() || active() !== target) return;
      await ctx.ui.dialog.alert({ title: "ChatGPT Dot", message: note.text });
      if (valid() && active() === target) acknowledge(note);
    } catch {
      if (valid())
        toast(
          "Не удалось открыть сообщение Dot. Попробуйте ещё раз.",
          "warning",
        );
    } finally {
      setOpening(false);
    }
  }
  const deleted = ctx.data.on("session.deleted", ({ data }) => {
    const chat = data.sessionID;
    setInbox((list) => list.filter((n) => n.chat !== chat));
    void change((draft) => {
      for (const k of Object.keys(draft.chats))
        if (k.endsWith(":" + chat)) delete draft.chats[k];
    }).catch(() => {});
    draw();
  });
  const sessions = ctx.data.session;
  const seen = new Set(),
    pending = new Set();
  let channel,
    link,
    disposed = false;
  function toast(message, variant = "info", sessionID?) {
    if (!disposed && preferences().notify !== false)
      ctx.ui.toast.show({
        title: "ChatGPT Dots",
        message: message.slice(0, 220),
        variant,
        duration: 4500,
        sessionID,
      });
  }
  function find(evt) {
    const list = sessions.message.list(evt.chat);
    const start = list.findIndex((m) => m.id === evt.turn && m.type === "user");
    if (start < 0) return;
    let last;
    for (const m of list.slice(start + 1)) {
      if (m.type === "user") break;
      if (
        m.type === "assistant" &&
        m.model.providerID === "relay" &&
        m.model.id === "dot"
      )
        last = m;
    }
    return last;
  }
  async function append(evt, detached = false) {
    const id =
      evt.chat +
      ":" +
      evt.turn +
      ":" +
      (evt.message_id || evt.job_id || evt.sequence);
    if (!evt.text || seen.has(id) || pending.has(id)) return;
    if (history.chats[storageKey(evt.chat)]?.some((n) => n.id === id)) return;
    const origin = channel;
    pending.add(id);
    try {
      for (const wait of [
        0, 500, 1500, 3000, 6000, 12000, 24000, 30000, 30000,
      ]) {
        if (wait) await new Promise((r) => setTimeout(r, wait));
        if (disposed || origin !== channel) return;
        if (!sessions.get(evt.chat)) {
          if (wait < 1500) continue;
          return;
        }
        if (!find(evt)) await sessions.message.sync(evt.chat);
        const m = find(evt);
        if (!m) {
          if (wait < 1500) continue;
          return;
        }
        if (detached) {
          if (
            !m.error &&
            (!m.time.completed || sessions.status(evt.chat) === "running")
          )
            continue;
          if (
            m.content?.some((p) => p.type === "text" && p.text?.trim()) &&
            !m.error
          )
            return;
        }
        if (disposed || origin !== channel) return;
        seen.add(id);
        if (seen.size > 512) seen.delete(seen.values().next().value);
        const key = storageKey(evt.chat);
        const agent = m.agent || "build";
        const note: Note = {
          chat: evt.chat,
          turn: evt.turn,
          after: m.id,
          id,
          text: evt.text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ""),
          inline: !!evt.inline_job,
          unread: !evt.inline_job && preferences().notify !== false,
          created: evt.created * 1000 || Date.now(),
          order: evt.sequence || evt.created * 1000 || Date.now(),
          agent: agent[0].toUpperCase() + agent.slice(1),
        };
        setInbox((items) => [...items.slice(-99), note]);
        if (note.inline) return;
        draw();
        try {
          await change((draft) => {
            const list = draft.chats[key] || [];
            if (!list.some((item) => item.id === id))
              draft.chats[key] = [...list, note];
          });
        } catch {
          toast(
            "Не удалось сохранить сообщение Dot локально.",
            "warning",
            evt.chat,
          );
        }
        return;
      }
    } finally {
      pending.delete(id);
    }
  }
  function connect() {
    const next = userLink();
    if (link?.base === next?.base && link?.key === next?.key) return;
    channel?.stop();
    rows.clear();
    setFallback([]);
    setUnread([]);
    dismissed.clear();
    link = next;
    setScope(
      link
        ? createHash("sha256")
            .update(link.base + "\0" + link.key)
            .digest("hex")
        : "",
    );
    channel = undefined;
    seen.clear();
    setInbox([]);
    if (!link) return;
    // Delay socket creation until the local model list is available.
    refresh();
  }
  function refresh() {
    if (disposed || !link) return;
    const models = ctx.data.location.model.list();
    if (!models) return;
    const enabled = models.some(
      (m) => m.providerID === "relay" && m.id === "dot" && m.enabled !== false,
    );
    if (!enabled) {
      channel?.stop();
      channel = undefined;
      return;
    }
    if (channel) return;
    channel = dotChannel({
      states: new Map(),
      toast,
      append,
      active: (e) => !!find(e),
    });
    channel.listen({ options: { baseURL: link.base, apiKey: link.key } });
  }
  function open(chat = ctx.ui.router.current().sessionID) {
    const items = messages(chat);
    return ctx.ui.dialog.alert({
      title: "ChatGPT Dots",
      message:
        items.map((i) => i.text).join("\n\n──────────\n\n") ||
        "Для этого диалога новых сообщений нет.",
    });
  }
  function indicator(chat) {
    const alerts = () => (notify() ? unread() : []);
    const label = () => {
      if (opening()) return "● Dot · Открываю…";
      const count = alerts().length;
      const first = alerts()[0];
      if (!first) return "";
      if (first.chat !== chat()) {
        const title =
          (sessions.get(first.chat)?.title || "Другой чат")
            .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
            .replace(/\s+/g, " ")
            .trim() || "Другой чат";
        const max = Math.min(34, Math.max(8, ctx.renderer.width - 50));
        const letters = Array.from(title);
        const short =
          letters.length > max
            ? letters.slice(0, max - 1).join("") + "…"
            : title;
        return (
          "● Dot · +" +
          count +
          "  → " +
          short +
          (ctx.renderer.width < 65 ? "" : "   Перейти")
        );
      }
      if (ctx.renderer.width < 65) return "● Dot · +" + count + "  ↑";
      const word = {
        one: "новое сообщение",
        few: "новых сообщения",
        many: "новых сообщений",
      }[new Intl.PluralRules("ru").select(count)];
      return (
        "● Dot · " + (count > 1 ? count + " " : "") + word + "   ↑ Перейти"
      );
    };
    return (
      <box flexShrink={0}>
        {alerts().length > 0 && (
          <box flexDirection="row" paddingLeft={3} flexShrink={0}>
            <text
              fg={ctx.themeMode === "dark" ? "#70beff" : "#1266a4"}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                void visit(alerts()[0]);
              }}
            >
              {label()}
            </text>
            <text
              fg={ctx.themeMode === "dark" ? "#aaaaaa" : "#595959"}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                void visit(alerts()[0], false);
              }}
            >
              {"   × "}
            </text>
          </box>
        )}
      </box>
    );
  }
  const home = ctx.ui.slot({
    append: "home.footer",
    render: () => indicator(() => undefined),
  });
  const off = ctx.ui.slot({
    append: "session.composer.top",
    render: (props) => {
      const current = () =>
        notify() ? fallback().filter((i) => i.chat === props.sessionID) : [];
      return (
        <box flexShrink={0}>
          {indicator(() => props.sessionID)}
          {!unread().length && current().length > 0 && (
            <box paddingLeft={3} onMouseDown={() => open(props.sessionID)}>
              <text>{current().at(-1)?.text.slice(0, 250)}</text>
              <text fg="#63a9de">ChatGPT Dot · Открыть сообщения</text>
            </box>
          )}
        </box>
      );
    },
  });
  const tick = () => {
    setNotify(preferences().notify !== false);
    connect();
    refresh();
  };
  const timer = setInterval(tick, 4000);
  const repaint = setInterval(draw, 500);
  tick();
  return {
    open: () => open(),
    stop() {
      disposed = true;
      clearInterval(timer);
      clearInterval(repaint);
      deleted();
      rows.clear();
      channel?.stop();
      off();
      home();
    },
  };
}
