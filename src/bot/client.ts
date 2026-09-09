import {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  Status,
} from "discord.js";
import type { ClaudeManager } from '../claude/manager.js';
import { CommandHandler } from './commands.js';
import type { MCPPermissionServer } from '../mcp/server.js';

// ヘルスチェックの間隔と、不健全と判定してから強制再起動するまでの猶予時間。
const HEALTH_CHECK_INTERVAL_MS = 60_000;
const HEALTH_UNHEALTHY_THRESHOLD_MS = 3 * 60_000;

export class DiscordBot {
  public client: Client; // Make public so MCP server can access it
  private commandHandler: CommandHandler;
  private mcpServer?: MCPPermissionServer;

  constructor(
    private claudeManager: ClaudeManager,
    private allowedUserId: string
  ) {
    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMessageReactions, // Add reactions for approval
      ],
    });

    this.commandHandler = new CommandHandler(claudeManager, allowedUserId);
    this.setupEventHandlers();
    this.startHealthWatchdog();
  }

  /**
   * Set the MCP server for handling approval reactions
   */
  setMCPServer(mcpServer: MCPPermissionServer): void {
    this.mcpServer = mcpServer;
  }

  private setupEventHandlers(): void {
    this.client.once("ready", async () => {
      console.log(`Bot is ready! Logged in as ${this.client.user?.tag}`);
      await this.commandHandler.registerCommands(
        process.env.DISCORD_TOKEN!,
        this.client.user!.id
      );
    });

    this.client.on("interactionCreate", async (interaction) => {
      await this.commandHandler.handleInteraction(interaction);
    });

    this.client.on("messageCreate", async (message) => {
      await this.handleMessage(message);
    });

    // Handle reactions for MCP approval
    this.client.on("messageReactionAdd", async (reaction, user) => {
      await this.handleReactionAdd(reaction, user);
    });

    // ゲートウェイ接続がゾンビ化（プロセスは生きているがDiscordから孤立）した場合、
    // discord.jsの内部再接続に任せず即座にプロセスを終了させる。
    // run_bot.sh/launchdの自己修復ループ（プロセス終了→tmux死亡→launchd再起動）を
    // 確実に発動させ、無反応のまま居座ることを防ぐ。
    this.client.on("shardDisconnect", (event, shardId) => {
      console.error(`Discord shard ${shardId} disconnected (code ${event.code}). Exiting for self-healing restart.`);
      process.exit(1);
    });

    this.client.on("shardError", (error, shardId) => {
      console.error(`Discord shard ${shardId} error:`, error);
      process.exit(1);
    });

    this.client.on("invalidated", () => {
      console.error("Discord session invalidated. Exiting for self-healing restart.");
      process.exit(1);
    });

    this.client.on("error", (error) => {
      console.error("Discord client error:", error);
      process.exit(1);
    });

    // 再接続の試行・成功は従来ログに一切出ておらず、静かに詰まっていても
    // 気づけなかった。可視化のためだけに追加（自己修復トリガーではない）。
    this.client.on("shardReconnecting", (shardId) => {
      console.warn(`Discord shard ${shardId} reconnecting...`);
    });

    this.client.on("shardResume", (shardId, replayedEvents) => {
      console.log(`Discord shard ${shardId} resumed (replayed ${replayedEvents} events).`);
    });
  }

  /**
   * discord.jsのゾンビ接続検知・再接続処理に任せきりにせず、
   * ゲートウェイの実際の生存状態（shardステータス／ping更新）を定期的に
   * 自前で監視する。再接続が内部で無音のまま詰まり続けるケース
   * （shardDisconnect等のイベントが一切発火しないケース）を検知し、
   * 一定時間不健全な状態が続いたら強制終了して自己修復ループに委ねる。
   */
  private startHealthWatchdog(): void {
    let lastPing = -1;
    let lastPingChangedAt = Date.now();
    let unhealthySince: number | null = null;
    let checkCount = 0;

    setInterval(() => {
      checkCount++;
      const ping = this.client.ws.ping;
      const isReady = this.client.isReady() && this.client.ws.status === Status.Ready;

      if (ping !== lastPing) {
        lastPing = ping;
        lastPingChangedAt = Date.now();
      }
      const pingStale = Date.now() - lastPingChangedAt > HEALTH_UNHEALTHY_THRESHOLD_MS;
      const healthy = isReady && !pingStale;

      // Log every 10th check (every ~10 minutes with 60s interval)
      if (checkCount % 10 === 0) {
        console.log(
          `[HEALTH CHECK #${checkCount}] healthy=${healthy}, isReady=${isReady}, wsStatus=${this.client.ws.status}, ping=${ping}ms, pingStale=${pingStale}`
        );
      }

      if (healthy) {
        if (unhealthySince !== null) {
          console.log(
            `[HEALTH CHECK] Recovered after ${(Date.now() - unhealthySince) / 1000}s downtime`
          );
        }
        unhealthySince = null;
        return;
      }

      if (unhealthySince === null) {
        unhealthySince = Date.now();
        console.warn(
          `[HEALTH WARNING] Unhealthy detected: isReady=${isReady}, wsStatus=${this.client.ws.status}, ping=${ping}ms, pingStale=${pingStale}`
        );
        return;
      }

      const downtimeMs = Date.now() - unhealthySince;
      if (downtimeMs > HEALTH_UNHEALTHY_THRESHOLD_MS) {
        console.error(
          `[HEALTH CRITICAL] Unresponsive for ${downtimeMs / 1000}s (threshold: ${HEALTH_UNHEALTHY_THRESHOLD_MS / 1000}s). Exiting for self-healing restart.`
        );
        process.exit(1);
      }
    }, HEALTH_CHECK_INTERVAL_MS);
  }

  /**
   * Handle reaction add events for MCP approval
   */
  private async handleReactionAdd(reaction: any, user: any): Promise<void> {
    // Ignore bot reactions
    if (user.bot) return;

    // Only process reactions from the authorized user
    if (user.id !== this.allowedUserId) return;

    // Only process ✅ and ❌ reactions
    if (reaction.emoji.name !== '✅' && reaction.emoji.name !== '❌') return;

    console.log(`Discord: Reaction ${reaction.emoji.name} by ${user.id} on message ${reaction.message.id}`);

    // Pass to MCP server if available
    if (this.mcpServer) {
      const approved = reaction.emoji.name === '✅';
      this.mcpServer.getPermissionManager().handleApprovalReaction(
        reaction.message.channelId,
        reaction.message.id,
        user.id,
        approved
      );
    }
  }

  private async handleMessage(message: any): Promise<void> {
    if (message.author.bot) return;

    console.log("MESSAGE CREATED", message.id);

    if (message.author.id !== this.allowedUserId) {
      return;
    }

    const channelId = message.channelId;

    // Atomic check-and-lock: if channel is already processing, skip
    if (this.claudeManager.hasActiveProcess(channelId)) {
      console.log(
        `Channel ${channelId} is already processing, skipping new message`
      );
      return;
    }

    const channelName =
      message.channel && "name" in message.channel
        ? message.channel.name
        : "default";
    
    // Don't run in general channel
    if (channelName === "general") {
      return;
    }
    
    const sessionId = this.claudeManager.getSessionId(channelId);

    console.log(`Received message in channel: ${channelName} (${channelId})`);
    console.log(`Message content: ${message.content}`);
    console.log(`Existing session ID: ${sessionId || "none"}`);

    try {
      // hasActiveProcessチェック直後・awaitを挟む前に予約する。
      // （旧実装はchannel.sendのawait後に予約しており、連投時にチェックを
      //  両方すり抜けて同一チャンネルで2プロセスが並走する競合があった）
      this.claudeManager.reserveChannel(channelId, sessionId, null);

      // Check if we have an existing session
      const isNewSession = !sessionId;

      // Create status embed
      const statusEmbed = new EmbedBuilder()
        .setColor(0xFFD700); // Yellow for startup

      if (isNewSession) {
        statusEmbed
          .setTitle("🆕 Starting New Session")
          .setDescription("Initializing Claude Code...");
      } else {
        statusEmbed
          .setTitle("🔄 Continuing Session")
          .setDescription(`**Session ID:** ${sessionId}\nResuming Claude Code...`);
      }

      // Create initial Discord message
      const reply = await message.channel.send({ embeds: [statusEmbed] });
      console.log("Created Discord message:", reply.id);
      this.claudeManager.setDiscordMessage(channelId, reply);

      // Create Discord context for MCP server
      const discordContext = {
        channelId: channelId,
        channelName: channelName,
        userId: message.author.id,
        messageId: message.id,
      };

      await this.claudeManager.runClaudeCode(channelId, channelName, message.content, sessionId, discordContext);
    } catch (error) {
      console.error("Error running Claude Code:", error);
      
      // Clean up on error
      this.claudeManager.clearSession(channelId);
      
      const errorMessage = error instanceof Error ? error.message : String(error);
      try {
        await message.channel.send(`Error: ${errorMessage}`);
      } catch (sendError) {
        console.error("Failed to send error message:", sendError);
      }
    }
  }

  async login(token: string): Promise<void> {
    await this.client.login(token);
  }
}