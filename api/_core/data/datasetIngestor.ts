import crypto from 'node:crypto';
import zlib from 'node:zlib';

export type DatasetSourceType = 'csv' | 'xlsx' | 'json' | 'parquet' | 'external_url' | 'api';
export type InferredColumnType =
  | 'integer'
  | 'float'
  | 'boolean'
  | 'datetime'
  | 'categorical'
  | 'text'
  | 'empty';

export interface ColumnProfile {
  name: string;
  originalName: string;
  inferredType: InferredColumnType;
  nullable: boolean;
  totalCount: number;
  nonNullCount: number;
  missingCount: number;
  missingPct: number;
  uniqueCount: number;
  sampleValues: unknown[];
  numericStats?: {
    min: number;
    max: number;
    sum: number;
    mean: number;
    median: number;
    stdDev: number;
    variance: number;
    q25: number;
    q75: number;
    iqr: number;
    skewness: number;
    kurtosis: number;
    zeroCount: number;
    negativeCount: number;
  };
  topCategories?: Array<{ value: string; count: number; pct: number }>;
  datetimeRange?: {
    minIso: string;
    maxIso: string;
    spanHours: number;
  };
}

export interface DatasetQualityWarning {
  code: string;
  severity: 'info' | 'warning' | 'error';
  column?: string;
  message: string;
}

export interface IngestedDatasetResult {
  sourceType: DatasetSourceType;
  sha256: string;
  sizeBytes: number;
  rowCount: number;
  columnCount: number;
  duplicateRowCount: number;
  columns: ColumnProfile[];
  warnings: DatasetQualityWarning[];
  rows: Record<string, unknown>[];
  parquetMetadata?: {
    magicValid: boolean;
    footerLengthBytes: number;
    numRowsDeclared: number;
    schemaColumns: string[];
    rowGroupsDecoded: boolean;
    rowGroupCount?: number;
    compression?: string;
    engine?: string;
  };
  sheetNames?: string[];
  selectedSheet?: string;
}

export interface DatasetIngestOptions {
  sourceType: DatasetSourceType;
  filename?: string;
  maxBytes?: number;
  maxRows?: number;
  csvDelimiter?: string;
  sheetIndex?: number;
}

export class DatasetValidationError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'DatasetValidationError';
    this.code = code;
    this.details = details;
  }
}

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_ROWS = 250_000;

const RESERVED_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty'
]);

function normalizeHeaderNames(rawHeaders: string[]): Array<{ original: string; normalized: string }> {
  const seen = new Map<string, number>();
  return rawHeaders.map((raw, idx) => {
    const trimmed = raw.replace(/^\uFEFF/, '').trim();
    const candidate = trimmed || `column_${idx + 1}`;
    const base = RESERVED_OBJECT_KEYS.has(candidate.toLowerCase())
      ? `col_${candidate}`
      : candidate;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const normalized = count === 1 ? base : `${base}_${count}`;
    return { original: trimmed || candidate, normalized };
  });
}

function detectCsvDelimiter(firstLines: string): string {
  const candidates = [',', '\t', ';', '|'];
  const line = firstLines.split(/\r?\n/).find((l) => l.trim().length > 0) ?? '';
  let best = ',';
  let bestCount = 0;
  for (const cand of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === cand) count += 1;
    }
    if (count > bestCount) {
      bestCount = count;
      best = cand;
    }
  }
  return best;
}

function parseCsvRows(text: string, delimiter: string, maxRows: number): string[][] {
  const cleaned = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i += 1;
      currentRow.push(currentField);
      if (currentRow.length > 1 || currentRow[0] !== '') {
        rows.push(currentRow);
        if (rows.length > maxRows + 1) {
          throw new DatasetValidationError(
            'DATASET_ROW_LIMIT_EXCEEDED',
            `CSV exceeds maximum supported inline row limit (${maxRows} rows).`
          );
        }
      }
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      if (currentRow.length > 1 || currentRow[0] !== '') {
        rows.push(currentRow);
        if (rows.length > maxRows + 1) {
          throw new DatasetValidationError(
            'DATASET_ROW_LIMIT_EXCEEDED',
            `CSV exceeds maximum supported inline row limit (${maxRows} rows).`
          );
        }
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw new DatasetValidationError('MALFORMED_CSV', 'Unterminated quoted field in CSV input.');
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.length > 1 || currentRow[0] !== '') {
      rows.push(currentRow);
    }
  }

  return rows;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function extractZipEntries(buffer: Buffer): Map<string, Buffer> {
  if (
    buffer.length < 22 ||
    buffer[0] !== 0x50 ||
    buffer[1] !== 0x4b ||
    buffer[2] !== 0x03 ||
    buffer[3] !== 0x04
  ) {
    throw new DatasetValidationError(
      'INVALID_XLSX_MAGIC',
      'File does not start with a valid ZIP/OOXML signature for XLSX.'
    );
  }

  // Locate End of Central Directory (PK\x05\x06) scanning backwards from end
  const minOffset = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (
      buffer[i] === 0x50 &&
      buffer[i + 1] === 0x4b &&
      buffer[i + 2] === 0x05 &&
      buffer[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new DatasetValidationError('CORRUPT_XLSX_ARCHIVE', 'Missing ZIP central directory.');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const maxEntries = 256;
  if (totalEntries > maxEntries) {
    throw new DatasetValidationError(
      'XLSX_ENTRY_LIMIT',
      `XLSX archive contains ${totalEntries} entries (maximum allowed: ${maxEntries}).`
    );
  }
  if (cdOffset > eocdOffset) {
    throw new DatasetValidationError('CORRUPT_XLSX_ARCHIVE', 'Invalid ZIP central directory offset.');
  }

  const entries = new Map<string, Buffer>();
  let cursor = cdOffset;
  let actualTotalUncompressedBytes = 0;
  const maxTotalUncompressed = 64 * 1024 * 1024;
  const maxEntryUncompressed = 32 * 1024 * 1024;
  const maxInflationRatio = 100;

  for (let e = 0; e < totalEntries && cursor + 46 <= eocdOffset; e += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new DatasetValidationError('CORRUPT_XLSX_ARCHIVE', 'Invalid ZIP central directory record.');
    }
    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    if (cursor + 46 + nameLen > eocdOffset) {
      throw new DatasetValidationError('CORRUPT_XLSX_ARCHIVE', 'Truncated ZIP central directory filename.');
    }
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new DatasetValidationError('CORRUPT_XLSX_ARCHIVE', 'Invalid ZIP local file header.');
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > buffer.length || dataStart > buffer.length) {
      throw new DatasetValidationError('CORRUPT_XLSX_ARCHIVE', 'Truncated ZIP entry payload.');
    }
    const compressedSlice = buffer.subarray(dataStart, dataStart + compressedSize);
    const remainingBudget = maxTotalUncompressed - actualTotalUncompressedBytes;
    if (remainingBudget <= 0) {
      throw new DatasetValidationError(
        'XLSX_DECOMPRESSION_LIMIT',
        'Expanded XLSX XML size exceeds safety limit.'
      );
    }
    const entryBudget = Math.min(maxEntryUncompressed, remainingBudget);

    let payload: Buffer;
    if (compressionMethod === 0) {
      if (compressedSlice.length > entryBudget) {
        throw new DatasetValidationError(
          'XLSX_DECOMPRESSION_LIMIT',
          'Expanded XLSX XML size exceeds safety limit.'
        );
      }
      payload = Buffer.from(compressedSlice);
    } else if (compressionMethod === 8) {
      try {
        // Bound output inside zlib itself regardless of what the ZIP header claims
        payload = zlib.inflateRawSync(compressedSlice, { maxOutputLength: entryBudget });
      } catch (err) {
        const errCode = (err as { code?: string })?.code;
        if (errCode === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
          throw new DatasetValidationError(
            'XLSX_DECOMPRESSION_LIMIT',
            'Expanded XLSX XML size exceeds bounded decompression budget.'
          );
        }
        throw new DatasetValidationError(
          'CORRUPT_XLSX_ARCHIVE',
          `Failed to decompress XLSX entry "${name}".`
        );
      }
      if (
        payload.length > 512 * 1024 &&
        compressedSlice.length > 0 &&
        payload.length / compressedSlice.length > maxInflationRatio
      ) {
        throw new DatasetValidationError(
          'XLSX_COMPRESSION_RATIO_LIMIT',
          'Suspicious XLSX compression ratio detected (possible ZIP bomb).'
        );
      }
    } else {
      throw new DatasetValidationError(
        'UNSUPPORTED_XLSX_COMPRESSION',
        `Unsupported ZIP compression method ${compressionMethod}.`
      );
    }

    actualTotalUncompressedBytes += payload.length;
    if (actualTotalUncompressedBytes > maxTotalUncompressed) {
      throw new DatasetValidationError(
        'XLSX_DECOMPRESSION_LIMIT',
        'Expanded XLSX XML size exceeds safety limit.'
      );
    }
    entries.set(name, payload);
  }

  return entries;
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Za-z]/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

function isExcelDateNumFmt(numFmtId: number, formatCode?: string): boolean {
  if (
    (numFmtId >= 14 && numFmtId <= 22) ||
    (numFmtId >= 45 && numFmtId <= 47) ||
    numFmtId === 27 ||
    numFmtId === 30 ||
    numFmtId === 36
  ) {
    return true;
  }
  if (!formatCode) return false;
  const cleaned = formatCode.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').toLowerCase();
  return /[ymdhis]/.test(cleaned) && !/#|0\.0/.test(cleaned);
}

function excelSerialToIso(serial: number): string {
  // Excel 1900 epoch with Lotus 1900 leap-year bug adjustment for serial > 59
  const adjusted = serial > 60 ? serial - 1 : serial;
  const baseMs = Date.UTC(1899, 11, 31) + Math.round(adjusted * 86_400_000);
  const d = new Date(baseMs);
  if (Math.abs(serial - Math.trunc(serial)) < 1e-6) {
    return d.toISOString().slice(0, 10);
  }
  return d.toISOString();
}

function parseXlsxBuffer(
  buffer: Buffer,
  sheetIndex: number,
  maxRows: number
): { rawGrid: unknown[][]; sheetNames: string[]; selectedSheet: string } {
  const entries = extractZipEntries(buffer);
  const workbookBuf = entries.get('xl/workbook.xml');
  if (!workbookBuf) {
    throw new DatasetValidationError('INVALID_XLSX_WORKBOOK', 'Missing xl/workbook.xml in XLSX archive.');
  }
  const workbookXml = workbookBuf.toString('utf8');

  // Resolve xl/_rels/workbook.xml.rels target mapping (rId -> xl/...)
  const relTargets = new Map<string, string>();
  const relsBuf = entries.get('xl/_rels/workbook.xml.rels');
  if (relsBuf) {
    const relsXml = relsBuf.toString('utf8');
    for (const m of relsXml.matchAll(/<Relationship\b([^>]+)\/?>/g)) {
      const attrs = m[1] ?? '';
      const idM = attrs.match(/\bId="([^"]+)"/);
      const targetM = attrs.match(/\bTarget="([^"]+)"/);
      if (idM && targetM) {
        const cleanTarget = targetM[1].replace(/^\/+/, '');
        const resolvedPath = cleanTarget.startsWith('xl/') ? cleanTarget : `xl/${cleanTarget}`;
        relTargets.set(idM[1], resolvedPath);
      }
    }
  }

  const sheetsMeta: Array<{ name: string; entryPath: string | null }> = [];
  for (const m of workbookXml.matchAll(/<sheet\b([^>]+)\/?>/g)) {
    const attrs = m[1] ?? '';
    const nameM = attrs.match(/\bname="([^"]+)"/);
    const ridM = attrs.match(/\br:id="([^"]+)"/);
    const sheetName = nameM ? decodeXmlEntities(nameM[1]) : `Sheet${sheetsMeta.length + 1}`;
    const entryPath = ridM ? (relTargets.get(ridM[1]) ?? null) : null;
    sheetsMeta.push({ name: sheetName, entryPath });
  }
  if (sheetsMeta.length === 0) {
    sheetsMeta.push({ name: 'Sheet1', entryPath: 'xl/worksheets/sheet1.xml' });
  }
  const sheetNames = sheetsMeta.map((s) => s.name);

  // Parse styles.xml date formats for numeric serial date conversion
  const dateStyleIndices = new Set<number>();
  const stylesBuf = entries.get('xl/styles.xml');
  if (stylesBuf) {
    const stylesXml = stylesBuf.toString('utf8');
    const customNumFmts = new Map<number, string>();
    for (const fm of stylesXml.matchAll(/<numFmt\b([^>]+)\/?>/g)) {
      const attrs = fm[1] ?? '';
      const idM = attrs.match(/\bnumFmtId="(\d+)"/);
      const codeM = attrs.match(/\bformatCode="([^"]+)"/);
      if (idM && codeM) {
        customNumFmts.set(Number(idM[1]), decodeXmlEntities(codeM[1]));
      }
    }
    const cellXfsSection = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? '';
    let xfIdx = 0;
    for (const xm of cellXfsSection.matchAll(/<xf\b([^>]*)(?:\/>|>[\s\S]*?<\/xf>)/g)) {
      const attrs = xm[1] ?? '';
      const numFmtM = attrs.match(/\bnumFmtId="(\d+)"/);
      const applyNumM = attrs.match(/\bapplyNumberFormat="([^"]+)"/);
      const fmtId = numFmtM ? Number(numFmtM[1]) : 0;
      if (applyNumM?.[1] !== '0' && isExcelDateNumFmt(fmtId, customNumFmts.get(fmtId))) {
        dateStyleIndices.add(xfIdx);
      }
      xfIdx += 1;
    }
  }

  // Parse shared strings if present
  const sharedStrings: string[] = [];
  const ssBuf = entries.get('xl/sharedStrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    const siMatches = ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g);
    for (const m of siMatches) {
      const inner = m[1];
      const parts: string[] = [];
      for (const t of inner.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)) {
        parts.push(decodeXmlEntities(t[1]));
      }
      sharedStrings.push(parts.join(''));
    }
  }

  const targetIdx = Math.max(0, Math.min(sheetsMeta.length - 1, sheetIndex));
  const selectedSheet = sheetsMeta[targetIdx].name;
  const fallbackSheetPath = `xl/worksheets/sheet${targetIdx + 1}.xml`;
  const resolvedSheetPath = sheetsMeta[targetIdx].entryPath;
  const sheetBuf =
    (resolvedSheetPath ? entries.get(resolvedSheetPath) : undefined) ??
    entries.get(fallbackSheetPath) ??
    entries.get('xl/worksheets/sheet1.xml');
  if (!sheetBuf) {
    throw new DatasetValidationError(
      'MISSING_XLSX_SHEET',
      `Worksheet "${selectedSheet}" XML not found in XLSX archive.`
    );
  }

  const sheetXml = sheetBuf.toString('utf8');
  const rawGrid: unknown[][] = [];
  const rowMatches = sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g);
  for (const rowMatch of rowMatches) {
    const rowCells: unknown[] = [];
    const cellMatches = rowMatch[1].matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g);
    for (const cm of cellMatches) {
      const attrs = cm[1] ?? '';
      const inner = cm[2] ?? '';
      const refMatch = attrs.match(/\br="([A-Za-z]+\d+)"/);
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const styleMatch = attrs.match(/\bs="(\d+)"/);
      const colIdx = refMatch ? colRefToIndex(refMatch[1]) : rowCells.length;
      const cellType = typeMatch ? typeMatch[1] : 'n';
      const styleIdx = styleMatch ? Number(styleMatch[1]) : -1;

      let value: unknown = null;
      if (cellType === 'inlineStr') {
        const parts: string[] = [];
        for (const t of inner.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g)) {
          parts.push(decodeXmlEntities(t[1]));
        }
        value = parts.join('');
      } else {
        const vMatch = inner.match(/<v(?:\s+[^>]*)?>([\s\S]*?)<\/v>/);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : null;
        if (rawV !== null) {
          if (cellType === 's') {
            value = sharedStrings[Number(rawV)] ?? rawV;
          } else if (cellType === 'b') {
            value = rawV === '1' || rawV.toLowerCase() === 'true';
          } else if (cellType === 'str' || cellType === 'e') {
            value = rawV;
          } else {
            const num = Number(rawV);
            if (Number.isFinite(num) && rawV.trim() !== '') {
              value = styleIdx >= 0 && dateStyleIndices.has(styleIdx) && num > 0 && num < 2_958_466
                ? excelSerialToIso(num)
                : num;
            } else {
              value = rawV;
            }
          }
        }
      }
      rowCells[colIdx] = value;
    }
    rawGrid.push(rowCells);
    if (rawGrid.length > maxRows + 1) {
      throw new DatasetValidationError(
        'DATASET_ROW_LIMIT_EXCEEDED',
        `Worksheet exceeds maximum supported inline row limit (${maxRows} rows).`
      );
    }
  }

  return { rawGrid, sheetNames, selectedSheet };
}

function parseJsonBuffer(buffer: Buffer, maxRows: number): Record<string, unknown>[] {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (!text) {
    throw new DatasetValidationError('EMPTY_DATASET', 'JSON dataset is empty.');
  }

  let parsedRows: unknown[] = [];
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        parsedRows = parsed;
      } else if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        if (Array.isArray(obj.rows)) parsedRows = obj.rows;
        else if (Array.isArray(obj.data)) parsedRows = obj.data;
        else if (Array.isArray(obj.records)) parsedRows = obj.records;
        else parsedRows = [obj];
      } else {
        throw new DatasetValidationError('INVALID_JSON_SHAPE', 'JSON root must be an array or object of rows.');
      }
    } catch (err) {
      if (err instanceof DatasetValidationError) throw err;
      // Fallback: NDJSON (newline delimited JSON objects)
      const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
      parsedRows = lines.map((line, i) => {
        try {
          return JSON.parse(line) as unknown;
        } catch {
          throw new DatasetValidationError('MALFORMED_JSON', `Invalid JSON syntax at NDJSON line ${i + 1}.`);
        }
      });
    }
  } else {
    throw new DatasetValidationError('MALFORMED_JSON', 'JSON input must start with { or [.');
  }

  if (parsedRows.length > maxRows) {
    throw new DatasetValidationError(
      'DATASET_ROW_LIMIT_EXCEEDED',
      `JSON dataset exceeds maximum row limit (${maxRows}).`
    );
  }

  return parsedRows.map((row, idx) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new DatasetValidationError('INVALID_JSON_ROW', `Row ${idx + 1} must be a JSON object.`);
    }
    const flat: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        for (const [subK, subV] of Object.entries(v as Record<string, unknown>)) {
          flat[`${k}.${subK}`] = subV;
        }
      } else if (Array.isArray(v)) {
        flat[k] = JSON.stringify(v);
      } else {
        flat[k] = v;
      }
    }
    return flat;
  });
}

function readThriftVarint(buf: Buffer, offset: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length && shift < 49) {
    const byte = buf[pos++];
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      return { value: result, next: pos };
    }
    shift += 7;
  }
  return { value: result, next: pos };
}

function decodeZigZag(n: number): number {
  return (n >>> 1) ^ -(n & 1);
}

function skipThriftField(buf: Buffer, offset: number, ttype: number): number {
  let pos = offset;
  switch (ttype) {
    case 1:
    case 2:
      return pos;
    case 3:
      return pos + 1;
    case 4:
    case 5:
    case 6:
      return readThriftVarint(buf, pos).next;
    case 7:
      return pos + 8;
    case 8: {
      const len = readThriftVarint(buf, pos);
      return len.next + len.value;
    }
    case 9:
    case 10: {
      if (pos >= buf.length) return pos;
      const head = buf[pos++];
      let count = (head >>> 4) & 0x0f;
      if (count === 15) {
        const v = readThriftVarint(buf, pos);
        count = v.value;
        pos = v.next;
      }
      const elemType = head & 0x0f;
      for (let i = 0; i < count && pos < buf.length; i += 1) {
        pos = skipThriftField(buf, pos, elemType);
      }
      return pos;
    }
    case 12: {
      let lastId = 0;
      while (pos < buf.length) {
        const hdr = buf[pos++];
        if (hdr === 0) break;
        const delta = (hdr >>> 4) & 0x0f;
        const ft = hdr & 0x0f;
        lastId = delta === 0 ? decodeZigZag(readThriftVarint(buf, pos).value) : lastId + delta;
        if (delta === 0) pos = readThriftVarint(buf, pos).next;
        pos = skipThriftField(buf, pos, ft);
      }
      return pos;
    }
    default:
      return pos;
  }
}

export function inspectParquetFooter(buffer: Buffer): {
  magicValid: boolean;
  footerLengthBytes: number;
  numRowsDeclared: number;
  schemaColumns: string[];
} {
  if (
    buffer.length < 12 ||
    buffer.subarray(0, 4).toString('ascii') !== 'PAR1' ||
    buffer.subarray(buffer.length - 4).toString('ascii') !== 'PAR1'
  ) {
    throw new DatasetValidationError(
      'INVALID_PARQUET_MAGIC',
      'File does not contain valid PAR1 header and footer magic bytes.'
    );
  }
  const footerLen = buffer.readUInt32LE(buffer.length - 8);
  const footerStart = buffer.length - 8 - footerLen;
  if (footerLen <= 0 || footerStart < 4) {
    throw new DatasetValidationError('CORRUPT_PARQUET_FOOTER', 'Parquet footer length is invalid.');
  }

  const footer = buffer.subarray(footerStart, buffer.length - 8);
  const schemaColumns: string[] = [];
  let numRowsDeclared = 0;
  let pos = 0;
  let lastFieldId = 0;

  while (pos < footer.length) {
    const hdr = footer[pos++];
    if (hdr === 0) break;
    const delta = (hdr >>> 4) & 0x0f;
    const ft = hdr & 0x0f;
    if (delta === 0) {
      const f = readThriftVarint(footer, pos);
      lastFieldId = decodeZigZag(f.value);
      pos = f.next;
    } else {
      lastFieldId += delta;
    }

    if (lastFieldId === 2 && (ft === 9 || ft === 10)) {
      // SchemaElement list
      const listHdr = footer[pos++];
      let count = (listHdr >>> 4) & 0x0f;
      if (count === 15) {
        const cv = readThriftVarint(footer, pos);
        count = cv.value;
        pos = cv.next;
      }
      for (let i = 0; i < count && pos < footer.length; i += 1) {
        let sLast = 0;
        let name = '';
        let hasChildren = false;
        while (pos < footer.length) {
          const sh = footer[pos++];
          if (sh === 0) break;
          const sd = (sh >>> 4) & 0x0f;
          const sft = sh & 0x0f;
          if (sd === 0) {
            const sv = readThriftVarint(footer, pos);
            sLast = decodeZigZag(sv.value);
            pos = sv.next;
          } else {
            sLast += sd;
          }
          if (sLast === 4 && sft === 8) {
            const nl = readThriftVarint(footer, pos);
            name = footer.subarray(nl.next, nl.next + nl.value).toString('utf8');
            pos = nl.next + nl.value;
          } else if (sLast === 5 && sft === 5) {
            hasChildren = true;
            pos = readThriftVarint(footer, pos).next;
          } else {
            pos = skipThriftField(footer, pos, sft);
          }
        }
        if (name && !hasChildren && name !== 'schema') {
          schemaColumns.push(name);
        }
      }
    } else if (lastFieldId === 3 && ft === 6) {
      const v = readThriftVarint(footer, pos);
      numRowsDeclared = decodeZigZag(v.value);
      pos = v.next;
    } else {
      pos = skipThriftField(footer, pos, ft);
    }
  }

  return {
    magicValid: true,
    footerLengthBytes: footerLen,
    numRowsDeclared,
    schemaColumns
  };
}

function coerceScalarValue(raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'boolean') return raw;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString();
  const s = String(raw).trim();
  if (s === '' || s.toLowerCase() === 'null' || s.toLowerCase() === 'na' || s.toLowerCase() === 'nan') {
    return null;
  }
  const lower = s.toLowerCase();
  if (lower === 'true' || lower === 'false') {
    return lower === 'true';
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1] ?? sorted[base];
  return sorted[base] + rest * (next - sorted[base]);
}

function profileColumns(
  rows: Record<string, unknown>[],
  columnOrder: Array<{ normalized: string; original: string }>
): { columns: ColumnProfile[]; warnings: DatasetQualityWarning[]; duplicateRowCount: number } {
  const warnings: DatasetQualityWarning[] = [];
  const totalCount = rows.length;

  // Duplicate detection using compact fixed-size row digests instead of retaining full JSON strings
  const seenHashes = new Set<string>();
  let duplicateRowCount = 0;
  for (const r of rows) {
    const sig = crypto.createHash('sha256').update(JSON.stringify(r)).digest('base64').slice(0, 24);
    if (seenHashes.has(sig)) duplicateRowCount += 1;
    else seenHashes.add(sig);
  }
  if (duplicateRowCount > 0) {
    warnings.push({
      code: 'DUPLICATE_ROWS_DETECTED',
      severity: 'info',
      message: `${duplicateRowCount} exact duplicate row(s) detected across ${totalCount} rows.`
    });
  }

  const columns: ColumnProfile[] = columnOrder.map(({ normalized, original }) => {
    const nonNullValues: unknown[] = [];
    const sampleValues: unknown[] = [];
    const uniqueSet = new Set<string>();

    let intCount = 0;
    let numCount = 0;
    let boolCount = 0;
    let dateCount = 0;
    const nums: number[] = [];
    const datesMs: number[] = [];
    const categoryFreq = new Map<string, number>();

    for (const row of rows) {
      const val = row[normalized];
      if (val === null || val === undefined) continue;
      nonNullValues.push(val);
      if (sampleValues.length < 5) sampleValues.push(val);
      const key = String(val);
      uniqueSet.add(key);
      categoryFreq.set(key, (categoryFreq.get(key) ?? 0) + 1);

      if (typeof val === 'number' && Number.isFinite(val)) {
        numCount += 1;
        nums.push(val);
        if (Number.isInteger(val)) intCount += 1;
      } else if (typeof val === 'boolean') {
        boolCount += 1;
      } else if (typeof val === 'string') {
        if (/^\d{4}-\d{2}-\d{2}/.test(val)) {
          const ms = Date.parse(val);
          if (Number.isFinite(ms)) {
            dateCount += 1;
            datesMs.push(ms);
          }
        }
      }
    }

    const nonNullCount = nonNullValues.length;
    const missingCount = totalCount - nonNullCount;
    const missingPct = totalCount > 0 ? Number(((missingCount / totalCount) * 100).toFixed(2)) : 0;
    const uniqueCount = uniqueSet.size;

    let inferredType: InferredColumnType = 'empty';
    if (nonNullCount > 0) {
      if (numCount / nonNullCount >= 0.85) {
        inferredType = intCount === numCount ? 'integer' : 'float';
      } else if (boolCount / nonNullCount >= 0.85) {
        inferredType = 'boolean';
      } else if (dateCount / nonNullCount >= 0.85) {
        inferredType = 'datetime';
      } else if (uniqueCount <= Math.max(25, Math.floor(nonNullCount * 0.25))) {
        inferredType = 'categorical';
      } else {
        inferredType = 'text';
      }
    }

    if (missingPct >= 30) {
      warnings.push({
        code: 'HIGH_MISSINGNESS',
        severity: 'warning',
        column: normalized,
        message: `Column "${normalized}" has ${missingPct}% missing values (${missingCount}/${totalCount}).`
      });
    }
    if (nonNullCount > 1 && uniqueCount === 1) {
      warnings.push({
        code: 'CONSTANT_COLUMN',
        severity: 'info',
        column: normalized,
        message: `Column "${normalized}" is constant (${String(sampleValues[0])}) with zero variance.`
      });
    }

    const profile: ColumnProfile = {
      name: normalized,
      originalName: original,
      inferredType,
      nullable: missingCount > 0,
      totalCount,
      nonNullCount,
      missingCount,
      missingPct,
      uniqueCount,
      sampleValues
    };

    if (nums.length > 0 && (inferredType === 'integer' || inferredType === 'float')) {
      const sorted = [...nums].sort((a, b) => a - b);
      const n = sorted.length;
      const sum = sorted.reduce((acc, v) => acc + v, 0);
      const mean = sum / n;
      const variance =
        n > 1 ? sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1) : 0;
      const stdDev = Math.sqrt(variance);
      const popStd = Math.sqrt(sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n);
      const skewness =
        popStd > 0 && n >= 3
          ? sorted.reduce((acc, v) => acc + ((v - mean) / popStd) ** 3, 0) / n
          : 0;
      const kurtosis =
        popStd > 0 && n >= 4
          ? sorted.reduce((acc, v) => acc + ((v - mean) / popStd) ** 4, 0) / n - 3
          : 0;
      const q25 = quantile(sorted, 0.25);
      const median = quantile(sorted, 0.5);
      const q75 = quantile(sorted, 0.75);

      profile.numericStats = {
        min: sorted[0],
        max: sorted[n - 1],
        sum,
        mean,
        median,
        stdDev,
        variance,
        q25,
        q75,
        iqr: q75 - q25,
        skewness,
        kurtosis,
        zeroCount: sorted.filter((v) => v === 0).length,
        negativeCount: sorted.filter((v) => v < 0).length
      };
    } else if (datesMs.length > 0 && inferredType === 'datetime') {
      const minMs = Math.min(...datesMs);
      const maxMs = Math.max(...datesMs);
      profile.datetimeRange = {
        minIso: new Date(minMs).toISOString(),
        maxIso: new Date(maxMs).toISOString(),
        spanHours: Number(((maxMs - minMs) / 3_600_000).toFixed(2))
      };
    }

    if (inferredType === 'categorical' || inferredType === 'boolean') {
      profile.topCategories = Array.from(categoryFreq.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([value, count]) => ({
          value,
          count,
          pct: nonNullCount > 0 ? Number(((count / nonNullCount) * 100).toFixed(2)) : 0
        }));
    }

    return profile;
  });

  return { columns, warnings, duplicateRowCount };
}

export function buildIngestedResultFromDecodedParquet(params: {
  buffer: Buffer;
  rawRows: Array<Record<string, unknown>>;
  declaredRowCount?: number;
  rowGroupCount?: number;
  compression?: string;
  engine?: string;
  footerMeta?: {
    magicValid: boolean;
    footerLengthBytes: number;
    numRowsDeclared: number;
    schemaColumns: string[];
  };
}): IngestedDatasetResult {
  const sha256 = crypto.createHash('sha256').update(params.buffer).digest('hex');
  const keySet = new Set<string>(params.footerMeta?.schemaColumns ?? []);
  for (const obj of params.rawRows) {
    for (const key of Object.keys(obj)) keySet.add(key);
  }
  const headers = normalizeHeaderNames(Array.from(keySet));
  const rows = params.rawRows.map((src) => {
    const out: Record<string, unknown> = {};
    for (const h of headers) {
      out[h.normalized] = coerceScalarValue(src[h.original]);
    }
    return out;
  });
  const profiled = profileColumns(rows, headers);
  const totalRowCount =
    typeof params.declaredRowCount === 'number' && params.declaredRowCount > rows.length
      ? params.declaredRowCount
      : rows.length;

  return {
    sourceType: 'parquet',
    sha256,
    sizeBytes: params.buffer.length,
    rowCount: totalRowCount,
    columnCount: headers.length,
    duplicateRowCount: profiled.duplicateRowCount,
    columns: profiled.columns,
    warnings:
      totalRowCount > rows.length
        ? [
            ...profiled.warnings,
            {
              code: 'PARQUET_SAMPLE_WINDOW_APPLIED',
              severity: 'info',
              message: `Decoded all ${totalRowCount} Parquet rows via DuckDB; in-memory TypeScript preview/fallback window holds ${rows.length} rows.`
            }
          ]
        : profiled.warnings,
    rows,
    parquetMetadata: {
      magicValid: params.footerMeta?.magicValid ?? true,
      footerLengthBytes: params.footerMeta?.footerLengthBytes ?? 0,
      numRowsDeclared: totalRowCount,
      schemaColumns: headers.map((h) => h.original),
      rowGroupsDecoded: true,
      rowGroupCount: params.rowGroupCount,
      compression: params.compression,
      engine: params.engine
    }
  };
}

export function ingestDatasetBuffer(
  buffer: Buffer,
  options: DatasetIngestOptions
): IngestedDatasetResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRows = options.maxRows ?? DEFAULT_MAX_ROWS;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new DatasetValidationError('EMPTY_FILE', 'Uploaded dataset buffer is empty.');
  }
  if (buffer.length > maxBytes) {
    throw new DatasetValidationError(
      'DATASET_TOO_LARGE',
      `Dataset size (${buffer.length} bytes) exceeds allowed limit (${maxBytes} bytes).`
    );
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  if (options.sourceType === 'csv') {
    if (buffer.subarray(0, Math.min(2048, buffer.length)).includes(0)) {
      throw new DatasetValidationError('INVALID_CSV_BINARY', 'Binary NUL bytes detected in CSV upload.');
    }
    const text = buffer.toString('utf8');
    const delimiter = options.csvDelimiter ?? detectCsvDelimiter(text.slice(0, 8192));
    const grid = parseCsvRows(text, delimiter, maxRows);
    if (grid.length === 0) {
      throw new DatasetValidationError('EMPTY_CSV', 'CSV file contains no header or data rows.');
    }
    const headers = normalizeHeaderNames(grid[0]);
    const rows: Record<string, unknown>[] = [];
    for (let r = 1; r < grid.length; r += 1) {
      const cells = grid[r];
      const obj: Record<string, unknown> = {};
      for (let c = 0; c < headers.length; c += 1) {
        obj[headers[c].normalized] = coerceScalarValue(cells[c]);
      }
      rows.push(obj);
    }
    const profiled = profileColumns(rows, headers);
    return {
      sourceType: 'csv',
      sha256,
      sizeBytes: buffer.length,
      rowCount: rows.length,
      columnCount: headers.length,
      duplicateRowCount: profiled.duplicateRowCount,
      columns: profiled.columns,
      warnings: profiled.warnings,
      rows
    };
  }

  if (options.sourceType === 'xlsx') {
    const parsed = parseXlsxBuffer(buffer, options.sheetIndex ?? 0, maxRows);
    if (parsed.rawGrid.length === 0) {
      throw new DatasetValidationError('EMPTY_XLSX', 'Selected XLSX worksheet contains no rows.');
    }
    const headerRow = (parsed.rawGrid[0] ?? []).map((v) => (v === null || v === undefined ? '' : String(v)));
    const headers = normalizeHeaderNames(headerRow);
    const rows: Record<string, unknown>[] = [];
    for (let r = 1; r < parsed.rawGrid.length; r += 1) {
      const cells = parsed.rawGrid[r] ?? [];
      if (cells.every((c) => c === null || c === undefined || String(c).trim() === '')) continue;
      const obj: Record<string, unknown> = {};
      for (let c = 0; c < headers.length; c += 1) {
        obj[headers[c].normalized] = coerceScalarValue(cells[c]);
      }
      rows.push(obj);
    }
    const profiled = profileColumns(rows, headers);
    return {
      sourceType: 'xlsx',
      sha256,
      sizeBytes: buffer.length,
      rowCount: rows.length,
      columnCount: headers.length,
      duplicateRowCount: profiled.duplicateRowCount,
      columns: profiled.columns,
      warnings: profiled.warnings,
      rows,
      sheetNames: parsed.sheetNames,
      selectedSheet: parsed.selectedSheet
    };
  }

  if (options.sourceType === 'json') {
    const rawObjects = parseJsonBuffer(buffer, maxRows);
    const keySet = new Set<string>();
    for (const obj of rawObjects) {
      for (const key of Object.keys(obj)) keySet.add(key);
    }
    const headers = normalizeHeaderNames(Array.from(keySet));
    const rows = rawObjects.map((src) => {
      const out: Record<string, unknown> = {};
      for (const h of headers) {
        out[h.normalized] = coerceScalarValue(src[h.original]);
      }
      return out;
    });
    const profiled = profileColumns(rows, headers);
    return {
      sourceType: 'json',
      sha256,
      sizeBytes: buffer.length,
      rowCount: rows.length,
      columnCount: headers.length,
      duplicateRowCount: profiled.duplicateRowCount,
      columns: profiled.columns,
      warnings: profiled.warnings,
      rows
    };
  }

  if (options.sourceType === 'parquet') {
    const pqMeta = inspectParquetFooter(buffer);
    const headers = normalizeHeaderNames(pqMeta.schemaColumns);
    return {
      sourceType: 'parquet',
      sha256,
      sizeBytes: buffer.length,
      rowCount: pqMeta.numRowsDeclared,
      columnCount: headers.length,
      duplicateRowCount: 0,
      columns: headers.map((h) => ({
        name: h.normalized,
        originalName: h.original,
        inferredType: 'text',
        nullable: true,
        totalCount: pqMeta.numRowsDeclared,
        nonNullCount: 0,
        missingCount: pqMeta.numRowsDeclared,
        missingPct: 0,
        uniqueCount: 0,
        sampleValues: []
      })),
      warnings: [
        {
          code: 'PARQUET_ROW_GROUPS_REQUIRE_PYTHON_DUCKDB',
          severity: 'warning',
          message:
            'Parquet PAR1 magic and Thrift footer schema validated cleanly. Full row-group decoding requires the DuckDB/PyArrow analytics service (never simulated).'
        }
      ],
      rows: [],
      parquetMetadata: {
        ...pqMeta,
        rowGroupsDecoded: false
      }
    };
  }

  throw new DatasetValidationError(
    'UNSUPPORTED_SOURCE_TYPE',
    `Unsupported dataset sourceType "${options.sourceType}".`
  );
}
