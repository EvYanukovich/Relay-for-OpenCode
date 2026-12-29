// CLI-only plugin. Always use user-level settings, never a project URL with stored credentials.
import { Plugin } from "@opencode/plugin/tui";
import { dotInbox } from "./dots.tsx";
import { userLink, imageApproval, modelRpc } from "../relay-core.js";
import { quotaWidget, relayLink } from "../relay-balance.tsx";
function connection() {
  const link = userLink();
  return link && relayLink(link.key, link.base);
}
export default Plugin.define({
  id: "relay-quota",
  setup(ctx) {
    const sync = async () => {
      try {
        const { ok, count } = await ctx.client.rpc(modelRpc).refresh({});
        if (!ok) throw new Error();
        ctx.ui.toast.show({
          title: "Relay",
          message: "Доступно моделей · " + count,
          variant: "success",
        });
      } catch {
        ctx.ui.toast.show({
          title: "Relay",
          message: "Не удалось обновить модели. Проверьте подключение к Relay.",
          variant: "warning",
        });
      }
    };
    const { indicator, menu, details, update, stop } = quotaWidget({
      session: () => ctx.ui.router.current().sessionID,
      select: (title, options, current) =>
        ctx.ui.dialog.select({ title, options, current }),
      alert: (title, message) => ctx.ui.dialog.alert({ title, message }),
      sync,
      inbox: () => inbox.open(),
      width: () => ctx.renderer.width,
      connection,
      ready: () => true,
      colors: () =>
        ctx.themeMode === "dark"
          ? {
              success: "#7fd7ab",
              warning: "#f1bf65",
              error: "#ff8282",
              textMuted: "#a2aab5",
            }
          : {
              success: "#117349",
              warning: "#975900",
              error: "#bb283b",
              textMuted: "#657181",
            },
      toast: (options) => ctx.ui.toast.show(options),
    });
    const inbox = dotInbox(ctx);
    const rpc = ctx.client.rpc(imageApproval);
    const off = [
      ctx.data.on("rpc.relay-approval.ask", async ({ data }) => {
        if (ctx.ui.router.current().sessionID !== data.sessionID) return;
        const answer = await ctx.ui.dialog.confirm({
          title: "Relay · разрешение для изображения",
          message: "Разрешить " + data.permission + " один раз?\n" + data.path,
          label: { confirm: "Разрешить", cancel: "Отклонить" },
        });
        await rpc
          .reply({ id: data.id, allow: answer === true })
          .catch(() => {});
      }),
      ctx.ui.slot({ append: "prompt.footer.status", render: indicator }),
      ctx.data.on("session.idle", update),
      ctx.data.on("session.status", update),
    ];
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "relay.models",
          title: "Синхронизировать модели Relay",
          group: "Relay",
          palette: true,
          slash: { name: "relay-models" },
          run: sync,
        },
        {
          id: "relay.center",
          title: "Relay · управление",
          group: "Relay",
          palette: true,
          slash: { name: "relay" },
          run: menu,
        },
        {
          id: "relay.inbox",
          title: "Сообщения Dot в текущем чате",
          group: "Relay",
          palette: true,
          slash: { name: "relay-inbox" },
          run: inbox.open,
        },
        {
          id: "relay.quota",
          title: "Остаток дневной квоты Relay",
          group: "Relay",
          palette: true,
          slash: { name: "relay-quota" },
          run: details,
        },
      ],
    }));
    return () => {
      inbox.stop();
      stop();
      for (const dispose of off) dispose?.();
    };
  },
});
