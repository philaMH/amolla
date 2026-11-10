// Chrome 네이티브 메시징 stdio 프레이밍: 4바이트 리틀엔디언 길이 + UTF-8 JSON.
// 호스트 → 브라우저 방향은 메시지 하나가 1MB를 넘으면 브라우저가 연결을 끊는다.

export const MAX_OUTGOING_BYTES = 1024 * 1024;

/** 들어오는 바이트 스트림을 메시지 단위로 잘라 onMessage에 넘기는 함수를 돌려준다. */
export function createDecoder(onMessage, onError = () => {}) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (buf.length < 4 + len) break;
      const body = buf.subarray(4, 4 + len);
      buf = buf.subarray(4 + len);
      let msg;
      try {
        msg = JSON.parse(body.toString('utf8'));
      } catch (err) {
        onError(err);
        continue;
      }
      onMessage(msg);
    }
  };
}

export function encode(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  if (body.length > MAX_OUTGOING_BYTES) {
    throw new Error(`message too large for native messaging: ${body.length} bytes`);
  }
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}
