import { userLink, catalog, sameList, shortRates } from "./relay-core.js";
// Register from tui.json in OpenCode V1.
import { quotaWidget, relayLink } from "./relay-balance.tsx";

export default {
  id: "relay-quota",
  async tui(api) {
    const session = () => api.route.current?.params?.sessionID;
    const select = (title, options, current) =>
      new Promise((resolve) => {
        const dlg = api.ui.dialog;
        dlg.replace(
          () => (
            <api.ui.DialogSelect
              title={title}
              options={options}
              current={current}
              onSelect={(o) => {
                resolve(o.value);
                dlg.clear();
              }}
            />
          ),
          () => resolve(undefined),
        );
        dlg.setSize("large");
      });
    const alert = (title, message) =>
      api.ui.dialog.replace(() => (
        <api.ui.DialogAlert
          title={title}
          message={message}
          onConfirm={() => api.ui.dialog.clear()}
        />
      ));
    const { indicator, menu, details, update, stop } = quotaWidget({
      session,
      select,
      alert,
      sync: () => sync(true),
      width: () => api.renderer.width,
      inbox: () => {
        const id = session();
        const messages = id
          ? api.state.session
              .messages(id)
              .filter(
                (m) =>
                  m.role === "assistant" &&
                  m.providerID === "relay" &&
                  m.modelID === "dot",
              )
              .flatMap((m) =>
                api.state
                  .part(m.id)
                  .filter((p) => p.type === "text" && p.id.startsWith("prt_f"))
                  .map((p) => p.text),
              )
          : [];
        return alert(
          "Сообщения Dot",
          messages.slice(-8).join("\n\n") ||
            "В текущем чате нет новых сообщений.",
        );
      },
      connection: () => {
        const p = api.state.provider.find((p) => p.id === "relay");
        return p && relayLink(p.options?.apiKey || p.key, p.options?.baseURL);
      },
      toast: (options) => api.ui.toast(options),
      colors: () => api.theme.current,
      ready: () => api.state.ready,
    });
    api.slots.register({
      slots: { home_prompt_right: indicator, session_prompt_right: indicator },
    });
    // 1.x caches providers per workspace. Reload only an idle workspace,
    // only when the server list really changed. Do not edit user config.
    let stopped = false,
      loading = false,
      applied;
    async function sync(manual = false) {
      if (stopped || loading || !api.state.ready) return;
      const note = (message, variant = "info") =>
        api.ui.toast({ title: "Relay", message, variant });
      loading = true;
      try {
        const p = api.state.provider.find((p) => p.id === "relay");
        const link = userLink();
        if (!link || !api.state.config.provider?.relay) return;
        const info = {};
        const ids = await catalog(link, info);
        if (stopped) return;
        if (!ids) {
          if (manual) note("Не удалось обновить модели.", "warning");
          return;
        }
        const current = Object.keys(p?.models || {}).sort();
        const signature = [
          ids,
          info.data?.map((m) => [m.id, shortRates(m), m.available]),
        ];
        const pricesOK =
          info.data?.every(
            (m) => !m.price || p?.models?.[m.id]?.name?.includes(shortRates(m)),
          ) ?? true;
        if (
          (sameList(ids, current) && pricesOK) ||
          (!manual && sameList(applied, signature))
        ) {
          applied = signature;
          if (manual) note("Доступно моделей · " + ids.length);
          return;
        }
        const state = await api.client.session.status();
        if (
          stopped ||
          !state.data ||
          Object.values(state.data).some((s) => s.type !== "idle")
        ) {
          if (manual) note("Обновлю после завершения активных запросов.");
          return;
        }
        const result = await api.client.instance.dispose();
        if (result.error) throw new Error();
        applied = signature;
        note("Модели обновлены · " + ids.length, "success");
      } catch {
        if (manual) note("Не удалось обновить модели.", "warning");
      } finally {
        loading = false;
      }
    }
    const timer = setInterval(() => void sync(), 60000);
    const off = [
      api.event.on("session.idle", update),
      api.event.on("session.status", update),
      api.event.on("message.updated", (e) => {
        if (
          e.properties.info.role === "assistant" &&
          e.properties.info.time.completed
        )
          update();
      }),
    ];
    if (api.command)
      off.push(
        api.command.register(() => [
          {
            title: "Relay · управление",
            value: "relay.center",
            category: "Relay",
            slash: { name: "relay" },
            onSelect: (dialog) => {
              dialog?.clear();
              void menu();
            },
          },
          {
            title: "Синхронизировать модели Relay",
            value: "relay.models",
            category: "Relay",
            slash: { name: "relay-models" },
            onSelect: (dialog) => {
              dialog?.clear();
              void sync(true);
            },
          },
          {
            title: "Остаток дневной квоты Relay",
            value: "relay.quota",
            category: "Relay",
            slash: { name: "relay-quota" },
            onSelect: (dialog) => {
              dialog?.clear();
              details();
            },
          },
        ]),
      );
    api.lifecycle.onDispose(() => {
      stopped = true;
      clearInterval(timer);
      stop();
      for (const dispose of off) dispose?.();
    });
  },
};
