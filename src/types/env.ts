import type {AgentMailbox} from '../core/agent-mailbox.js';

/** Cloudflare Workers 环境绑定。第一刀只保留核、Golem 和 MCP 需要的项。 */
export interface Env {
    XBOT_KV: KVNamespace;
    /** 跟 cf-worker 的 LWC_KV 是同一个库。近期梗在 `geng:recent`，没绑就当没有这份。 */
    LWC_KV?: KVNamespace;
    XBOT_DB: D1Database;
    /** agent 入站邮箱（Durable Object）。没绑时 `transport = ws` 自动回退 HTTP。 */
    AGENT_MAILBOX?: DurableObjectNamespace<AgentMailbox>;

    WECHAT_TOKEN?: string;
    WECHAT_API_BASE_URL?: string;
    /** 抖音边车的 HTTPS 根，例如 `https://douyin.example`。Worker 会 POST `{根}/send`。 */
    DOUYIN_API_BASE_URL?: string;
    /** 和边车 DOUYIN_TOKEN 同一把。没配时 /webhook/douyin 直接拒绝。 */
    DOUYIN_TOKEN?: string;
    /** 抖音主人 uid。私聊和群里 #开机 只认这个号。 */
    DOUYIN_OWNER_ID?: string;
    /** 抖音机器人自己的 uid。用来跳过自己的消息。 */
    DOUYIN_BOT_ID?: string;
    /** 全局对外名。所有适配器里都叫这个，默认小聪明儿。 */
    BOT_NAME?: string;
    /** 全局主人账号。未设时微信群回退 BOT_OWNER_WECHAT_ID。 */
    BOT_OWNER_ID?: string;
    BOT_OWNER_WECHAT_ID?: string;
    BOT_OWNER_WECHAT_NAME?: string;
    BOT_WECHAT_ID?: string;
    /** @deprecated 用 BOT_NAME。没配 BOT_NAME 时仍当对外名。 */
    BOT_WECHAT_NAME?: string;

    /** 自家 cf-mcp-tools。`#` 口令默认打这里。加别的 MCP 在 catalog.ts 的 MCP_SERVERS 登记后再加对应绑定。 */
    MCP_TOOLS_URL?: string;
    MCP_TOOLS_TOKEN?: string;
    /** cf-worker 截图接口。默认 `https://lwcfworker.dpdns.org/screenshot`。 */
    SCREENSHOT_URL?: string;
    /** 调 cf-worker 的同一把钥匙，值与 cf-worker 的 GATEWAY_API_KEY 相同。 */
    GATEWAY_API_KEY?: string;
    /** cf-worker 的 Service Binding。小模型请求优先走它的 /v1/chat/completions。 */
    CF_WORKER?: Fetcher;
    /** 网关模型名，格式 `上游/模型`。默认 `cnb/deepseek-v4-flash`。 */
    LLM_GATEWAY_MODEL?: string;

    /**
     * 猫娘主动开口的全局默认。每群可以用 `#猫娘设置` 单独改，改了就盖过这里。
     * 有人 @ 猫娘本人时出现的概率（%），默认 5。
     */
    NEKO_CHIME_MENTION_PERCENT?: string;
    /** 猫娘本人说话时接一句的概率（%），默认 3。 */
    NEKO_CHIME_SPEAK_PERCENT?: string;
    /** 两次接话至少隔几分钟，默认 10，0 表示不限。 */
    NEKO_CHIME_COOLDOWN_MINUTES?: string;

    AGENT_BRIDGE_BASE_URL?: string;
    AGENT_BRIDGE_TOKEN?: string;
    XBOT_CHANNEL_ENABLED?: string;
    XBOT_CHANNEL_GATEWAY_URL?: string;
    XBOT_CHANNEL_GATEWAY_TOKEN?: string;
    XBOT_CHANNEL_TIMEOUT_MS?: string;
    XBOT_CHANNEL_AUTO_FORWARD?: string;
    /** WebSocket 邮箱里消息保留多久（毫秒），默认 1800000（30 分钟），每条固定不续期。 */
    AGENT_WS_TTL_MS?: string;
    /** agent 不在线时是否照样入队等补发。默认关。 */
    AGENT_WS_QUEUE_OFFLINE?: string;

    /** SnailAI 服务根，例如 `https://host:8900`；若已是 `.../openapi/v1` 则原样用。 */
    SNAIL_AI_BASE_URL?: string;
    /** OpenAPI 路径前缀，默认 `snail-ai`。 */
    SNAIL_AI_PREFIX?: string;
    SNAIL_AI_APP_ID?: string;
    SNAIL_AI_TOKEN?: string;
    /** 智能体 id，默认 1。 */
    SNAIL_AI_AGENT_ID?: string;
    /** 同步对话超时，默认 180000。 */
    SNAIL_AI_TIMEOUT_MS?: string;

    /**
     * QwenPaw 公网根，例如 trycloudflare 或 named hostname。
     * Worker 会 POST `{QWENPAW_BASE_URL}/api/channels/xbot/inbound`。
     */
    QWENPAW_BASE_URL?: string;
    /** 入站 Bearer；未设时回退 AGENT_BRIDGE_TOKEN。 */
    QWENPAW_TOKEN?: string;
    /** QwenPaw inbound 超时，默认同 XBOT_CHANNEL_TIMEOUT_MS / 120000。 */
    QWENPAW_TIMEOUT_MS?: string;

    /**
     * Hermes gateway 公网根。Worker 会 POST `{HERMES_BASE_URL}/api/channels/xbot/inbound`。
     * 本机默认只听 127.0.0.1:8642，前面要有隧道。
     */
    HERMES_BASE_URL?: string;
    /** 入站 Bearer；未设时回退 AGENT_BRIDGE_TOKEN。 */
    HERMES_TOKEN?: string;
    /** Hermes inbound 超时，默认同 XBOT_CHANNEL_TIMEOUT_MS / 120000。 */
    HERMES_TIMEOUT_MS?: string;

    /**
     * DeepSeek Harness 公网根。Worker 会 POST `{HARNESS_BASE_URL}/api/channels/xbot/inbound`。
     */
    HARNESS_BASE_URL?: string;
    /** 入站 Bearer；未设时回退 AGENT_BRIDGE_TOKEN。 */
    HARNESS_TOKEN?: string;
    /** Harness inbound 超时，默认同 XBOT_CHANNEL_TIMEOUT_MS / 120000。 */
    HARNESS_TIMEOUT_MS?: string;

    /**
     * /admin/debug 的 Bearer。设置后开关接口要带这个 token。
     * 未设置时接口不鉴权。
     */
    ADMIN_TOKEN?: string;

    /** 浏览器调试适配器。未开时 /adapter/web 返回 404。上线前关掉。 */
    WEB_ADAPTER_ENABLED?: string;
    /** 可选。设置后 POST /adapter/web/message 需要 Bearer。 */
    WEB_ADAPTER_TOKEN?: string;

    /**
     * 远程 WAV/MP3 → SILK。默认 `https://api.chrelyonly.cn/convert`。
     * 设为 `off` 则只用本地 wasm。
     */
    SILK_CONVERT_URL?: string;

    /** 会话记录。未设或 true 时写入 D1 chat_message。 */
    CHAT_LOG_ENABLE?: string;
    /** 运行日志。未设或 true 时把 warn/error 写入 D1 app_log。 */
    APP_LOG_ENABLE?: string;
}
