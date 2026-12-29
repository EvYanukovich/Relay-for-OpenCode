// Relay OpenCode 1.x server plugin.
import { createHash } from "node:crypto";
import {
  imageClient,
  executeImage,
  imageDescription,
  dotChannel,
  catalog,
  userLink,
  modelLabel,
  relayHeaders,
  preferences,
} from "./relay-core.js";
async function imageTools(client, sessions, toast) {
  let tool;
  try {
    ({ tool } = await import("@opencode-ai/plugin"));
  } catch {
    void toast(
      "Для изображений требуется пакет @opencode-ai/plugin в папке настроек OpenCode.",
      "warning",
    );
    return {};
  }
  function define(edit) {
    const name = edit ? "relay_image_edit" : "relay_image_generate";
    return tool({
      description: imageDescription(edit),
      args: {
        prompt: tool.schema
          .string()
          .describe(
            "Image description or requested changes, including what to preserve",
          ),
        output: tool.schema
          .string()
          .describe("New relative PNG path, e.g. public/images/hero.png"),
        ...(edit
          ? {
              sources: tool.schema
                .array(tool.schema.string())
                .describe(
                  "1-4 relative PNG/JPEG/WebP paths or attachment:1 through attachment:4",
                ),
            }
          : {}),
        quality: tool.schema.enum(["auto", "low", "medium", "high"]).optional(),
      },
      async execute(args, ctx) {
        const link = sessions.get(ctx.sessionID);
        return executeImage(edit, args, ctx, link, async () => {
          const { data } = await client.session.message({
            path: { id: ctx.sessionID, messageID: link.turn },
          });
          return (
            data?.parts?.filter(
              (p) =>
                !p.ignored && p.type === "file" && p.mime?.startsWith("image/"),
            ) || []
          );
        });
      },
    });
  }
  return {
    relay_image_generate: define(false),
    relay_image_edit: define(true),
  };
}

const dot = (model) =>
  model?.providerID === "relay" && (model.modelID ?? model.id) === "dot";
const auxiliary = new Set(["title", "summary", "compaction"]);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (value) =>
  createHash("sha256").update(value).digest("hex").slice(0, 20);

export async function RelayDots({ client }) {
  let stopped = false;
  const states = new Map();
  const imageSessions = new Map();
  const pending = new Set();
  const toast = async (message, variant = "info") => {
    if (preferences().notify === false) return;
    try {
      await client.tui.showToast({
        body: {
          title: "ChatGPT Dots",
          message: message.slice(0, 220),
          variant,
          duration: 4500,
        },
      });
    } catch {}
  };

  // An OpenCode Part belongs to an existing assistant message. Never create a
  // user prompt, invoke a model or write to OpenCode's database directly.
  async function append(evt, detached = false) {
    // Already in the assistant's streaming text, including on WS replay.
    if (evt.inline_job) return;
    const { chat, turn, text } = evt;
    if (!text || !/^ses_[\w-]+$/.test(chat) || !/^msg_[\w-]+$/.test(turn))
      return;
    const id =
      "prt_f" +
      (evt.sequence || evt.created * 1000).toString(16).padStart(12, "0") +
      hash(evt.message_id || evt.job_id);
    if (pending.has(id)) return;
    pending.add(id);
    try {
      for (const wait of [
        0, 500, 1500, 3000, 6000, 12000, 24000, 30000, 30000,
      ]) {
        if (wait) await pause(wait);
        if (stopped) return;
        const { data } = await client.session.messages({ path: { id: chat } });
        const entry = data?.findLast(
          (m) =>
            m.info.parentID === turn &&
            m.info.role === "assistant" &&
            dot(m.info),
        );
        if (!entry) return;
        if (entry.parts.some((p) => p.id === id)) return;
        if (
          !detached &&
          !entry.info.time.completed &&
          !entry.info.error &&
          wait < 3000
        )
          continue;
        if (detached && !entry.info.time.completed && !entry.info.error)
          continue;
        if (
          detached &&
          entry.parts.some(
            (p) =>
              p.type === "text" && !p.id.startsWith("prt_f") && p.text?.trim(),
          )
        )
          return;
        const mid = entry.info.id;
        const body = {
          id,
          messageID: mid,
          sessionID: chat,
          type: "text",
          text: (detached ? "" : "**Dot · сообщение**\n\n") + text,
        };
        const result = await client._client.patch({
          url: "/session/" + chat + "/message/" + mid + "/part/" + id,
          body,
          headers: { "Content-Type": "application/json" },
        });
        if (result.error) continue;
        await toast("В диалоге новое сообщение от Dot.", "success");
        return;
      }
    } finally {
      pending.delete(id);
    }
  }
  function isAttachmentText(part, index, parts) {
    // OpenCode expands an explicit @file after its own Read permission check.
    // Do not forward unrelated synthetic instructions or system reminders.
    return (
      part.synthetic &&
      part.text?.startsWith("<path>") &&
      parts[index - 1]?.synthetic &&
      parts[index - 1]?.text?.startsWith("Called the Read tool") &&
      parts[index + 1]?.type === "file" &&
      !parts[index + 1].ignored &&
      parts[index + 1].mime === "text/plain" &&
      new TextEncoder().encode(part.text).length <= 16000
    );
  }
  const channel = dotChannel({ states, toast, append });
  // Delay until the provider registry is initialized. Reconnect for push
  // even when an existing chat is opened without sending another prompt.
  const resume = setTimeout(async () => {
    if (stopped) return;
    try {
      const { data } = await client.config.providers();
      const provider = data?.providers?.find(
        (p) => p.id === "relay" && p.models?.dot,
      );
      if (!stopped && provider) channel.listen(provider);
    } catch {}
  }, 1200);
  resume.unref?.();
  return {
    tool: await imageTools(client, imageSessions, toast),
    config: async (cfg) => {
      const p = cfg.provider?.relay;
      if (!p) return;
      let link = userLink();
      if (link?.base !== p.options?.baseURL?.replace(/\/$/, ""))
        link = undefined;
      if (p.options?.apiKey) {
        try {
          link = imageClient(p);
        } catch {
          link = undefined;
        }
      }
      const info = {};
      const ids = await catalog(link, info);
      const configured = p.models || {};
      if (ids)
        p.models = Object.fromEntries(
          ids.map((id) => [
            id,
            {
              ...configured[id],
              id,
              name: modelLabel(id, info, configured[id]?.name),
            },
          ]),
        );
      const models = p.models || {};
      for (const [name, model] of Object.entries(models)) {
        // Respect explicit opt-outs for ordinary providers. Undo the
        // text-only settings from the previous Dot installation.
        if (name === "dot") {
          Object.assign(model, {
            name: modelLabel("dot", info),
            tool_call: true,
            attachment: true,
          });
        } else {
          model.tool_call ??= true;
          model.attachment ??= true;
        }
        if (model.attachment && (name === "dot" || !model.modalities)) {
          model.modalities = { input: ["text", "image"], output: ["text"] };
        }
      }
      if (!models.dot) return;
      // Retire only the old Relay MCP wrapper commands.
      for (const name of ["dot", "dot-status", "dot-check"]) {
        if (cfg.command?.[name]?.template?.includes("relaydot_"))
          delete cfg.command[name];
      }
    },
    "experimental.chat.messages.transform": async (_, out) => {
      const last = out.messages.findLast((m) => m.info.role === "user")?.info;
      if (last?.role !== "user" || !dot(last.model)) return;
      out.messages = out.messages
        .filter(({ info }) => dot(info.role === "user" ? info.model : info))
        .map((m) => ({
          ...m,
          parts: m.parts.filter(
            (p, index, parts) =>
              (p.type === "tool" ||
                (p.type === "file" && p.mime?.startsWith("image/")) ||
                (p.type === "text" &&
                  (!p.synthetic || isAttachmentText(p, index, parts)))) &&
              !p.ignored,
          ),
        }))
        .filter((m) => m.parts.length);
      if (!out.messages.some((m) => m.info.id === last.id))
        throw new Error("Добавьте текст или изображение для Dot.");
    },
    "chat.headers": async (input, out) => {
      if (input.sessionID && !auxiliary.has(input.agent)) {
        imageSessions.delete(input.sessionID);
        if (input.model?.providerID === "relay") {
          try {
            const link = imageClient(input.provider, input.message.id);
            if (link) imageSessions.set(input.sessionID, link);
          } catch {}
        }
      }
      if (input.model?.providerID !== "relay") return;
      out.headers["x-relay-client"] = "opencode-1.7";
      if (!dot(input.model)) {
        Object.assign(
          out.headers,
          relayHeaders(
            input.sessionID,
            input.message?.id,
            auxiliary.has(input.agent),
            input.model?.id,
            input.provider?.options?.baseURL?.replace(/\/$/, ""),
          ),
        );
        if (input.sessionID)
          out.headers["x-opencode-session"] = input.sessionID;
        return;
      }
      const chat = input.sessionID,
        turn = input.message.id;
      out.headers["x-relay-chat"] = chat;
      out.headers["x-relay-turn"] = turn;
      if (auxiliary.has(input.agent)) {
        out.headers["x-relay-aux"] = input.agent;
        return;
      }
      out.headers["x-relay-dot-live"] = "1";
      states.set(chat, { turn });
      try {
        channel.listen(input.provider);
      } catch {
        void toast("Проверьте адрес Relay для уведомлений.", "warning");
      }
    },
    event: async ({ event }) => {
      if (event.type === "session.deleted") {
        imageSessions.delete(event.properties.info.id);
        states.delete(event.properties.info.id);
      }
      if (event.type === "server.instance.disposed") {
        stopped = true;
        channel.stop();
      }
    },
    dispose: async () => {
      stopped = true;
      clearTimeout(resume);
      channel.stop();
    },
  };
}
