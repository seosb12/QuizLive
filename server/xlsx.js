// ─────────────────────────────────────────────
// 엑셀(.xlsx) 읽기·쓰기 (외부 패키지 없이 Node 기본 기능만 사용)
//
// .xlsx 파일의 정체는 "XML 파일 여러 개를 묶은 ZIP"입니다.
//   xl/worksheets/sheet1.xml  ← 셀 내용
//   xl/sharedStrings.xml      ← 엑셀이 글자를 따로 모아두는 곳
// 그래서 ZIP을 풀고(zlib) XML에서 셀 값만 뽑아내면 읽을 수 있습니다.
//
// 서버에 새 패키지를 설치하지 않으려고 직접 구현했습니다.
// (서버 패키지를 다시 설치하면 내장 node.exe와 DB 모듈 버전이 어긋날 수 있음)
// ─────────────────────────────────────────────
const zlib = require("zlib");

// ── ZIP ──────────────────────────────────────
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// 문제 세트 엑셀은 보통 수십 KB. 넉넉하게 잡아도 이보다 크면 비정상 파일
const MAX_UNZIPPED_ENTRY = 50 * 1024 * 1024;
const MAX_UNZIPPED_TOTAL = 100 * 1024 * 1024;

function readZip(buffer) {
  // 파일 끝의 "목차 끝(EOCD)" 표시를 찾아서 목차(central directory)를 읽습니다.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("엑셀 파일 형식이 아닙니다.");

  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const files = {};
  let totalSize = 0;

  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("엑셀 파일이 손상되었습니다.");

    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);

    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);

    // 압축 폭탄(작은 파일이 풀면 수 GB가 되는 파일) 대비: 풀린 크기 상한
    const remaining = MAX_UNZIPPED_TOTAL - totalSize;
    if (remaining <= 0) throw new Error("엑셀 파일 내용이 너무 큽니다.");
    if (method === 0) files[name] = Buffer.from(data);
    else if (method === 8) {
      try {
        files[name] = zlib.inflateRawSync(data, { maxOutputLength: Math.min(MAX_UNZIPPED_ENTRY, remaining) });
      } catch (error) {
        if (error.code === "ERR_BUFFER_TOO_LARGE") throw new Error("엑셀 파일 내용이 너무 큽니다.");
        throw error;
      }
    }
    if (files[name]) totalSize += files[name].length;
    if (totalSize > MAX_UNZIPPED_TOTAL) throw new Error("엑셀 파일 내용이 너무 큽니다.");

    offset += 46 + nameLength + extraLength + commentLength;
  }

  return files;
}

function writeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const [name, content] of Object.entries(entries)) {
    const nameBuffer = Buffer.from(name, "utf8");
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const compressed = zlib.deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // 파일 이름 UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(0x00210000, 10); // 고정 시각 (1980-01-01)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    locals.push(local, nameBuffer, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0x00210000, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuffer);

    offset += 30 + nameBuffer.length + compressed.length;
  }

  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBuffer, end]);
}

// ── XML 도우미 ───────────────────────────────
function decodeXml(text) {
  return text
    .replace(/_x([0-9A-Fa-f]{4})_/g, (m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#x([0-9A-Fa-f]+);/g, (m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function encodeXml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // XML에 넣을 수 없는 제어문자 제거 (줄바꿈·탭은 유지)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

// <t> 태그 안의 글자를 모두 이어붙임 (서식이 섞인 글자 <r><t>..</t></r> 포함, 읽기 표시 <rPh> 제외)
function textOf(xml) {
  const withoutPhonetic = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let result = "";
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(withoutPhonetic))) result += decodeXml(m[1]);
  return result;
}

function columnIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)[0];
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function columnLetter(index) {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function formatNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  // 엑셀이 0.1+0.2 같은 값을 3.0000000000000004로 저장하는 경우 정리
  return String(Math.round(n * 1e9) / 1e9);
}

// ── 엑셀 읽기: 시트마다 2차원 배열(문자열)로 ──
function parseRows(sheetXml, shared) {
  const rows = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch;
  let nextRow = 0;
  while ((rowMatch = rowRe.exec(sheetXml))) {
    const rAttr = /\br="(\d+)"/.exec(rowMatch[1]);
    const rowIndex = rAttr ? Number(rAttr[1]) - 1 : nextRow;
    nextRow = rowIndex + 1;
    const row = [];

    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch;
    let nextCol = 0;
    while ((cellMatch = cellRe.exec(rowMatch[2]))) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2] || "";
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs);
      const col = ref ? columnIndex(ref[1]) : nextCol;
      nextCol = col + 1;

      const type = (/\bt="([^"]+)"/.exec(attrs) || [])[1] || "n";
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
      let value = "";

      if (type === "s") value = v ? shared[Number(v[1])] ?? "" : "";
      else if (type === "inlineStr") value = textOf(inner);
      else if (type === "str") value = v ? decodeXml(v[1]) : "";
      else if (type === "b") value = v && v[1] === "1" ? "TRUE" : "FALSE";
      else if (type === "e") value = "";
      else value = v ? formatNumber(v[1]) : "";

      row[col] = value;
    }

    rows[rowIndex] = Array.from(row, (cell) => cell ?? "");
  }

  return Array.from(rows, (row) => row ?? []);
}

// 모든 시트: [{ name, rows }] (엑셀에 보이는 순서대로)
function readWorkbook(buffer) {
  const files = readZip(buffer);

  const shared = [];
  const sharedXml = files["xl/sharedStrings.xml"]?.toString("utf8");
  if (sharedXml) {
    const siRe = /<si>([\s\S]*?)<\/si>|<si\/>/g;
    let m;
    while ((m = siRe.exec(sharedXml))) shared.push(m[1] ? textOf(m[1]) : "");
  }

  const workbook = files["xl/workbook.xml"]?.toString("utf8") || "";
  const rels = files["xl/_rels/workbook.xml.rels"]?.toString("utf8") || "";
  const sheets = [];
  const sheetRe = /<sheet\b([^>]*?)\/?>/g;
  let m;
  while ((m = sheetRe.exec(workbook))) {
    const name = decodeXml((/\bname="([^"]*)"/.exec(m[1]) || [])[1] || "");
    const rid = (/\br:id="([^"]+)"/.exec(m[1]) || [])[1];
    let sheetPath = null;
    if (rid) {
      const rel = new RegExp(`<Relationship\\b[^>]*\\bId="${rid}"[^>]*>`).exec(rels);
      const target = rel && /\bTarget="([^"]+)"/.exec(rel[0]);
      if (target) {
        const t = target[1].replace(/^\//, "");
        sheetPath = t.startsWith("xl/") ? t : `xl/${t}`;
      }
    }
    if (sheetPath && files[sheetPath]) sheets.push({ name, rows: parseRows(files[sheetPath].toString("utf8"), shared) });
  }

  // workbook.xml을 못 읽는 특이한 파일이면 sheet1.xml이라도
  if (sheets.length === 0 && files["xl/worksheets/sheet1.xml"]) {
    sheets.push({ name: "Sheet1", rows: parseRows(files["xl/worksheets/sheet1.xml"].toString("utf8"), shared) });
  }
  if (sheets.length === 0) throw new Error("엑셀 파일에서 시트를 찾을 수 없습니다.");

  return sheets;
}

// 첫 번째 시트만
function readSheet(buffer) {
  return readWorkbook(buffer)[0].rows;
}

// ── 엑셀 쓰기 ────────────────────────────────
// sheets: [{ name, rows: [[...], ...], widths: [..], header: true, validations: [{ col, list }] }]
function writeWorkbook(sheets) {
  const sheetEntries = {};

  sheets.forEach((sheet, sheetIndex) => {
    const lastCol = Math.max(1, ...sheet.rows.map((r) => r.length));
    const lastRow = Math.max(1, sheet.rows.length);

    const cols = (sheet.widths || [])
      .map(
        (w, i) =>
          `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${sheet.textColumns ? ' style="2"' : ""}${
            (sheet.hiddenColumns || []).includes(i) ? ' hidden="1"' : ""
          }/>`
      )
      .join("");

    const rowsXml = sheet.rows
      .map((row, r) => {
        const cells = row
          .map((value, c) => {
            if (value === null || value === undefined || value === "") return "";
            const ref = `${columnLetter(c)}${r + 1}`;
            const style = sheet.header && r === 0 ? 1 : 2;
            if (typeof value === "number") return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
            return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${encodeXml(value)}</t></is></c>`;
          })
          .join("");
        return `<row r="${r + 1}">${cells}</row>`;
      })
      .join("");

    const validations = (sheet.validations || [])
      .map(
        (v) =>
          `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${columnLetter(v.col)}2:${columnLetter(v.col)}1000"><formula1>"${encodeXml(v.list.join(","))}"</formula1></dataValidation>`
      )
      .join("");

    const freeze = sheet.header
      ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

    sheetEntries[`xl/worksheets/sheet${sheetIndex + 1}.xml`] =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<dimension ref="A1:${columnLetter(lastCol - 1)}${lastRow}"/>` +
      freeze +
      `<sheetFormatPr defaultRowHeight="18"/>` +
      (cols ? `<cols>${cols}</cols>` : "") +
      `<sheetData>${rowsXml}</sheetData>` +
      (validations ? `<dataValidations count="${sheet.validations.length}">${validations}</dataValidations>` : "") +
      `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` +
      `</worksheet>`;
  });

  const sheetList = sheets
    .map((s, i) => `<sheet name="${encodeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("");
  const sheetRels = sheets
    .map(
      (s, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join("");
  const sheetTypes = sheets
    .map(
      (s, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join("");

  return writeZip({
    "[Content_Types].xml":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      sheetTypes +
      `</Types>`,
    "_rels/.rels":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`,
    "xl/workbook.xml":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>${sheetList}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      sheetRels +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`,
    // 스타일: 0 기본 / 1 머리글(굵게, 배경색) / 2 본문(자동 줄바꿈, 위쪽 정렬)
    "xl/styles.xml":
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2"><font><sz val="11"/><name val="맑은 고딕"/><family val="2"/></font>` +
      `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="맑은 고딕"/><family val="2"/></font></fonts>` +
      `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FF1D1F33"/><bgColor indexed="64"/></patternFill></fill></fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="3">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
      `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>` +
      `<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>` +
      `</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
      `</styleSheet>`,
    ...sheetEntries,
  });
}

module.exports = { readSheet, readWorkbook, writeWorkbook, readZip, writeZip, crc32 };
