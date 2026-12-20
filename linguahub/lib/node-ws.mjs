import crypto from "node:crypto";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || "");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export function upgradeNodeWebSocket(req, socket, head) {
  const upgradeHeader = String(req.headers.upgrade || "").toLowerCase();
  const key = req.headers["sec-websocket-key"];
  if (upgradeHeader !== "websocket" || !key) {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return null;
  }

  const accept = crypto
    .createHash("sha1")
    .update(String(key).trim() + WS_GUID)
    .digest("base64");

  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  const messageListeners = [];
  const closeListeners = [];
  let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  let closed = false;
  let fragOpcode = null;
  let fragChunks = [];

  const adapter = {
    get readyState() {
      return closed || socket.destroyed ? 3 : 1;
    },
    send(text) {
      if (closed || socket.destroyed) return;
      try {
        socket.write(encodeFrame(0x1, Buffer.from(String(text), "utf8")));
      } catch {
      }
    },
    close(code = 1000, reason = "") {
      if (closed) return;
      closed = true;
      if (!socket.destroyed) {
        try {
          const reasonBuf = Buffer.from(String(reason || ""), "utf8");
          const body = Buffer.alloc(2 + reasonBuf.length);
          body.writeUInt16BE(code, 0);
          reasonBuf.copy(body, 2);
          socket.write(encodeFrame(0x8, body));
        } catch {
        }
        try {
          socket.end();
        } catch {
        }
      }
      for (const fn of closeListeners) {
        try {
          fn(code, reason);
        } catch {
        }
      }
    },
    onMessage(fn) {
      if (typeof fn === "function") messageListeners.push(fn);
    },
    onClose(fn) {
      if (typeof fn === "function") closeListeners.push(fn);
    }
  };

  function emitMessage(text) {
    for (const fn of messageListeners) {
      try {
        fn(text);
      } catch {
      }
    }
  }

  function processBuffer() {
    while (!closed && buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > 1048576n) {
          adapter.close(1009, "Message too big");
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > 1048576) {
        adapter.close(1009, "Message too big");
        return;
      }

      const maskLen = masked ? 4 : 0;
      const frameLen = offset + maskLen + payloadLen;
      if (buffer.length < frameLen) return;

      const mask = masked ? buffer.subarray(offset, offset + 4) : null;
      const rawPayload = Buffer.from(buffer.subarray(offset + maskLen, frameLen));
      buffer = buffer.subarray(frameLen);

      if (mask) {
        for (let i = 0; i < rawPayload.length; i++) {
          rawPayload[i] ^= mask[i & 3];
        }
      }

      if (opcode === 0x8) {
        adapter.close(1000, "Client closed");
        return;
      }
      if (opcode === 0x9) {
        if (!socket.destroyed) {
          try {
            socket.write(encodeFrame(0xA, rawPayload));
          } catch {
          }
        }
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }

      if (opcode === 0x0) {
        if (fragOpcode === null) continue;
        fragChunks.push(rawPayload);
        if (fin) {
          const combined = Buffer.concat(fragChunks);
          const wasText = fragOpcode === 0x1;
          fragOpcode = null;
          fragChunks = [];
          if (wasText) emitMessage(combined.toString("utf8"));
        }
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          if (opcode === 0x1) emitMessage(rawPayload.toString("utf8"));
        } else {
          fragOpcode = opcode;
          fragChunks = [rawPayload];
        }
      }
    }
  }

  socket.on("data", (chunk) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    processBuffer();
  });

  socket.on("close", () => {
    if (!closed) {
      closed = true;
      for (const fn of closeListeners) {
        try {
          fn(1006, "Socket closed");
        } catch {
        }
      }
    }
  });

  socket.on("error", () => {
    if (!closed) {
      adapter.close(1006, "Socket error");
    }
  });

  if (buffer.length) processBuffer();
  return adapter;
}
