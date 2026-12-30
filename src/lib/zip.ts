export interface ZipFileEntry {
  name: string;
  data: Uint8Array;
  modifiedAt?: Date;
}

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  return {
    dosTime: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
    dosDate: (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f),
  };
}

/**
 * Ensures unique filenames inside a ZIP archive (case-insensitive) while preserving extension.
 */
export function dedupeZipEntryNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((rawName) => {
    const clean = rawName.trim() || 'file.pdf';
    if (!used.has(clean.toLowerCase())) {
      used.add(clean.toLowerCase());
      return clean;
    }
    const dotIdx = clean.lastIndexOf('.');
    const base = dotIdx > 0 ? clean.slice(0, dotIdx) : clean;
    const ext = dotIdx > 0 ? clean.slice(dotIdx) : '';
    let counter = 2;
    while (used.has(`${base}-${counter}${ext}`.toLowerCase())) {
      counter++;
    }
    const candidate = `${base}-${counter}${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export function buildInvoicesZipFilename(filters?: {
  status?: string;
  fromDate?: string;
  toDate?: string;
}): string {
  const parts = ['US-Printings-Invoices'];
  const status = (filters?.status || 'all').trim();
  if (status && status !== 'all') {
    parts.push(status.replace(/\s+/g, '-'));
  } else {
    parts.push('All-Statuses');
  }
  const from = (filters?.fromDate || '').trim();
  const to = (filters?.toDate || '').trim();
  if (from && to) {
    parts.push(`${from}-to-${to}`);
  } else if (from) {
    parts.push(`from-${from}`);
  } else if (to) {
    parts.push(`until-${to}`);
  }
  return `${parts.join('-')}.zip`;
}

/**
 * Builds an uncompressed (STORE) standard ZIP archive in memory.
 * Zero external dependencies and ideal for PDFs (already FlateDecode-compressed).
 */
export function createZipBytes(entries: ZipFileEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const uniqueNames = dedupeZipEntryNames(entries.map((e) => e.name));

  const prepared = entries.map((entry, idx) => {
    const nameBytes = encoder.encode(uniqueNames[idx]);
    const checksum = crc32(entry.data);
    const { dosTime, dosDate } = toDosDateTime(entry.modifiedAt ?? new Date());
    return {
      nameBytes,
      data: entry.data,
      checksum,
      dosTime,
      dosDate,
      localHeaderOffset: 0,
    };
  });

  let localTotalSize = 0;
  let centralDirSize = 0;
  for (const item of prepared) {
    item.localHeaderOffset = localTotalSize;
    localTotalSize += 30 + item.nameBytes.length + item.data.length;
    centralDirSize += 46 + item.nameBytes.length;
  }

  const totalSize = localTotalSize + centralDirSize + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  let offset = 0;
  for (const item of prepared) {
    // Local file header signature (0x04034b50)
    view.setUint32(offset, 0x04034b50, true);
    view.setUint16(offset + 4, 20, true); // version needed to extract (2.0)
    view.setUint16(offset + 6, 0x0800, true); // general purpose bit flag (UTF-8)
    view.setUint16(offset + 8, 0, true); // compression method: STORE
    view.setUint16(offset + 10, item.dosTime, true);
    view.setUint16(offset + 12, item.dosDate, true);
    view.setUint32(offset + 14, item.checksum, true);
    view.setUint32(offset + 18, item.data.length, true); // compressed size
    view.setUint32(offset + 22, item.data.length, true); // uncompressed size
    view.setUint16(offset + 26, item.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // extra field length
    output.set(item.nameBytes, offset + 30);
    output.set(item.data, offset + 30 + item.nameBytes.length);
    offset += 30 + item.nameBytes.length + item.data.length;
  }

  const centralDirOffset = offset;
  for (const item of prepared) {
    // Central directory file header signature (0x02014b50)
    view.setUint32(offset, 0x02014b50, true);
    view.setUint16(offset + 4, 20, true); // version made by
    view.setUint16(offset + 6, 20, true); // version needed to extract
    view.setUint16(offset + 8, 0x0800, true); // UTF-8 filename flag
    view.setUint16(offset + 10, 0, true); // compression method: STORE
    view.setUint16(offset + 12, item.dosTime, true);
    view.setUint16(offset + 14, item.dosDate, true);
    view.setUint32(offset + 16, item.checksum, true);
    view.setUint32(offset + 20, item.data.length, true); // compressed size
    view.setUint32(offset + 24, item.data.length, true); // uncompressed size
    view.setUint16(offset + 28, item.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // extra field length
    view.setUint16(offset + 32, 0, true); // file comment length
    view.setUint16(offset + 34, 0, true); // disk number start
    view.setUint16(offset + 36, 0, true); // internal file attributes
    view.setUint32(offset + 38, 0, true); // external file attributes
    view.setUint32(offset + 42, item.localHeaderOffset, true);
    output.set(item.nameBytes, offset + 46);
    offset += 46 + item.nameBytes.length;
  }

  // End of central directory record (0x06054b50)
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true); // disk number
  view.setUint16(offset + 6, 0, true); // disk where central directory starts
  view.setUint16(offset + 8, prepared.length, true); // entries on this disk
  view.setUint16(offset + 10, prepared.length, true); // total entries
  view.setUint32(offset + 12, centralDirSize, true);
  view.setUint32(offset + 16, centralDirOffset, true);
  view.setUint16(offset + 20, 0, true); // comment length

  return output;
}

export function createZipBlob(entries: ZipFileEntry[]): Blob {
  const bytes = createZipBytes(entries);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: 'application/zip' });
}
