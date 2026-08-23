#!/usr/bin/env node

// MCP bridge script that connects stdio to our HTTP MCP server
const http = require('http');
const { Transform } = require('stream');

// Debug: Log environment variables at startup
console.error(`MCP Bridge startup: DISCORD_CHANNEL_ID=${process.env.DISCORD_CHANNEL_ID}, DISCORD_CHANNEL_NAME=${process.env.DISCORD_CHANNEL_NAME}, DISCORD_USER_ID=${process.env.DISCORD_USER_ID}`);

const MCP_SERVER_URL = 'http://localhost:3001/mcp';

// stdinの1回の'data'イベントには、複数行のJSON-RPCメッセージがまとまって
// 届くことも、1メッセージが複数回のイベントに分割されて届くこともある。
// 改行区切り（JSON Lines）として明示的にバッファリング・分割し、
// 完全な1行＝1メッセージ単位でHTTPリクエストを送る。
function forwardMessage(line) {
  return new Promise((resolve) => {
    const postData = line;

    // Add Discord context environment variables as headers
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'Content-Length': Buffer.byteLength(postData)
    };

    // Pass Discord environment variables as headers
    if (process.env.DISCORD_CHANNEL_ID) {
      headers['X-Discord-Channel-Id'] = process.env.DISCORD_CHANNEL_ID;
      console.error(`MCP Bridge: Adding Discord headers: channelId=${process.env.DISCORD_CHANNEL_ID}, channelName=${process.env.DISCORD_CHANNEL_NAME}, userId=${process.env.DISCORD_USER_ID}`);
    }
    if (process.env.DISCORD_CHANNEL_NAME) {
      headers['X-Discord-Channel-Name'] = process.env.DISCORD_CHANNEL_NAME;
    }
    if (process.env.DISCORD_USER_ID) {
      headers['X-Discord-User-Id'] = process.env.DISCORD_USER_ID;
    }
    if (process.env.DISCORD_MESSAGE_ID) {
      headers['X-Discord-Message-Id'] = process.env.DISCORD_MESSAGE_ID;
    }

    const options = {
      hostname: 'localhost',
      port: 3001,
      path: '/mcp',
      method: 'POST',
      headers
    };

    const req = http.request(options, (res) => {
      let responseData = '';

      res.on('data', (chunk) => {
        responseData += chunk;
      });

      res.on('end', () => {
        // Handle Server-Sent Events format
        if (responseData.startsWith('event: message\ndata: ')) {
          const jsonData = responseData.replace('event: message\ndata: ', '').trim();
          resolve(jsonData + '\n');
        } else {
          resolve(responseData);
        }
      });
    });

    req.on('error', (err) => {
      console.error('MCP Bridge Error:', err);
      resolve(JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32603,
          message: `MCP server connection failed: ${err.message}`
        },
        id: null
      }) + '\n');
    });

    req.write(postData);
    req.end();
  });
}

let lineBuffer = '';

// Transform stream to handle MCP messages
const mcpTransform = new Transform({
  objectMode: false,
  transform(chunk, encoding, callback) {
    lineBuffer += chunk.toString();
    const lines = lineBuffer.split('\n');
    // 末尾は改行未到達＝不完全な可能性があるため、次のチャンクに持ち越す
    lineBuffer = lines.pop();

    // 各メッセージは完了を待たずに並行して転送する。ここでawaitして直列化すると、
    // 1件（特にapprove_toolのようなDiscordリアクション待ちで数分単位になり得るもの）が
    // 詰まっただけで、後続の全メッセージ（他ツールの承認依頼など）がキューで待たされ、
    // 合計待ち時間が積み上がって10分タイムアウトに達しやすくなる不具合があった。
    // レスポンスはJSON-RPCの id で紐付けられるため、到着順が入れ替わっても問題ない。
    for (const line of lines) {
      if (!line.trim()) continue;
      forwardMessage(line).then((response) => this.push(response));
    }

    callback();
  }
});

// Connect stdin to our transform stream to stdout
process.stdin.pipe(mcpTransform).pipe(process.stdout);

// Handle process termination
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));