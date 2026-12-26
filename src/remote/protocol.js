'use strict';

const MAX_LINE_BYTES = 16 * 1024 * 1024;

/**
 * Framed NDJSON transport over a TLS stream.
 */
function createJsonLineTransport(socket, handlers = {}) {
  const onMessage = handlers.onMessage || (() => {});
  const onError = handlers.onError || (() => {});
  const onClose = handlers.onClose || (() => {});

  let closed = false;
  let chunks = [];
  let bufferedBytes = 0;

  function fail(error) {
    if (closed) return;
    closed = true;
    chunks = [];
    bufferedBytes = 0;
    onError(error);
    try { socket.destroy(error); } catch {}
  }

  function processBuffer(buffer) {
    let start = 0;
    while (start < buffer.length) {
      const nl = buffer.indexOf(0x0a, start);
      if (nl === -1) break;
      const slice = buffer.subarray(start, nl);
      start = nl + 1;
      if (!slice.length) continue;
      let parsed;
      try {
        parsed = JSON.parse(slice.toString('utf8'));
      } catch {
        fail(new Error('Received malformed protocol message.'));
        return null;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        fail(new Error('Protocol message must be a JSON object.'));
        return null;
      }
      onMessage(parsed);
      if (closed) return null;
    }
    return start < buffer.length ? buffer.subarray(start) : null;
  }

  socket.on('data', (chunk) => {
    if (closed) return;
    bufferedBytes += chunk.length;
    if (bufferedBytes > MAX_LINE_BYTES) {
      fail(new Error('Protocol frame exceeded maximum allowed size.'));
      return;
    }
    chunks.push(chunk);
    if (chunk.indexOf(0x0a) !== -1) {
      const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, bufferedBytes);
      chunks = [];
      bufferedBytes = 0;
      const remainder = processBuffer(combined);
      if (remainder && remainder.length) {
        chunks.push(remainder);
        bufferedBytes = remainder.length;
      }
    }
  });

  socket.on('error', (error) => {
    if (!closed) {
      closed = true;
      onError(error);
    }
  });

  socket.on('close', () => {
    if (!closed) closed = true;
    chunks = [];
    bufferedBytes = 0;
    onClose();
  });

  function send(message) {
    if (closed || socket.destroyed || !socket.writable) return false;
    const line = `${JSON.stringify(message)}\n`;
    socket.write(line, 'utf8');
    return true;
  }

  function close() {
    if (closed) return;
    closed = true;
    try { socket.end(); } catch {}
  }

  return {
    send,
    close,
    isClosed: () => closed
  };
}

module.exports = {
  MAX_LINE_BYTES,
  createJsonLineTransport
};
