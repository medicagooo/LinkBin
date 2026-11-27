interface ZipEntry { name: string; size: number; open: () => Promise<ReadableStream<Uint8Array>> }

const UINT32_MAX = 0xffffffff;
const UTF8_WITH_DESCRIPTOR = 0x808;
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  for (let bit = 0; bit < 8; bit++) byte = (byte >>> 1) ^ ((byte & 1) ? 0xedb88320 : 0);
  return byte;
});

function header(length: number, signature: number) {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, signature, true);
  return { bytes, view };
}

/** Files are stored without compression. Only directory headers and the current R2 chunk stay in memory. */
async function* zipChunks(entries: ZipEntry[]) {
  const directory: Uint8Array[] = [];
  const encoder = new TextEncoder();
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const start = offset;
    const local = header(30 + name.length, 0x04034b50);
    local.view.setUint16(4, 20, true);
    local.view.setUint16(6, UTF8_WITH_DESCRIPTOR, true);
    local.view.setUint16(12, 33, true);
    local.view.setUint16(26, name.length, true);
    local.bytes.set(name, 30);
    const reader = (await entry.open()).getReader();
    let length = 0;
    let crc = ~0;
    let complete = false;
    try {
      yield local.bytes;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > entry.size) throw new Error('A ZIP source changed while it was being downloaded');
        for (let i = 0; i < value.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ value[i]) & 255];
        yield value;
      }
      complete = true;
    } finally {
      try {
        if (!complete) await reader.cancel();
      } finally {
        reader.releaseLock();
      }
    }
    if (length !== entry.size) throw new Error('A ZIP source ended before its recorded size');
    const descriptor = header(16, 0x08074b50);
    descriptor.view.setUint32(4, ~crc, true);
    descriptor.view.setUint32(8, length, true);
    descriptor.view.setUint32(12, length, true);
    yield descriptor.bytes;
    offset += local.bytes.length + length + descriptor.bytes.length;

    const largeOffset = start >= UINT32_MAX;
    const extra = largeOffset ? 12 : 0;
    const central = header(46 + name.length + extra, 0x02014b50);
    central.view.setUint16(4, largeOffset ? 45 : 20, true);
    central.view.setUint16(6, largeOffset ? 45 : 20, true);
    central.view.setUint16(8, UTF8_WITH_DESCRIPTOR, true);
    central.view.setUint16(14, 33, true);
    central.view.setUint32(16, ~crc, true);
    central.view.setUint32(20, length, true);
    central.view.setUint32(24, length, true);
    central.view.setUint16(28, name.length, true);
    central.view.setUint16(30, extra, true);
    central.view.setUint32(42, largeOffset ? UINT32_MAX : start, true);
    central.bytes.set(name, 46);
    if (largeOffset) {
      const position = 46 + name.length;
      central.view.setUint16(position, 1, true);
      central.view.setUint16(position + 2, 8, true);
      central.view.setBigUint64(position + 4, BigInt(start), true);
    }
    directory.push(central.bytes);
  }

  const size = directory.reduce((sum, bytes) => sum + bytes.length, 0);
  yield* directory;
  const zip64 = offset >= UINT32_MAX || size >= UINT32_MAX;
  if (zip64) {
    const end64 = header(56, 0x06064b50);
    end64.view.setBigUint64(4, 44n, true);
    end64.view.setUint16(12, 45, true);
    end64.view.setUint16(14, 45, true);
    end64.view.setBigUint64(24, BigInt(entries.length), true);
    end64.view.setBigUint64(32, BigInt(entries.length), true);
    end64.view.setBigUint64(40, BigInt(size), true);
    end64.view.setBigUint64(48, BigInt(offset), true);
    yield end64.bytes;
    const locator = header(20, 0x07064b50);
    locator.view.setBigUint64(8, BigInt(offset + size), true);
    locator.view.setUint32(16, 1, true);
    yield locator.bytes;
  }
  const end = header(22, 0x06054b50);
  end.view.setUint16(8, entries.length, true);
  end.view.setUint16(10, entries.length, true);
  end.view.setUint32(12, Math.min(size, UINT32_MAX), true);
  end.view.setUint32(16, Math.min(offset, UINT32_MAX), true);
  yield end.bytes;
}

export function zipStream(entries: ZipEntry[]): ReadableStream<Uint8Array> {
  const chunks = zipChunks(entries);
  return new ReadableStream({
    async pull(controller) {
      const chunk = await chunks.next();
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    async cancel() { await chunks.return(undefined); },
  });
}
