// ─────────────────────────────────────────────
// 문제 세트 = 문제 폴더 안의 엑셀 파일 하나
//
//   문제 폴더/
//   ├─ 수련회 1일차.xlsx     ← 세트 하나
//   ├─ 넌센스.xlsx
//   ├─ media/                ← 문제에 넣은 사진·동영상
//   └─ 삭제된 세트/          ← 앱에서 지운 세트 (실수 대비 보관)
//
// 엑셀에서 직접 열어 문제를 써도 되고, 앱에서 추가·수정하면 그 파일에 저장됩니다.
// 폴더를 구글 드라이브·OneDrive 폴더로 지정하면 다른 PC와 자동으로 공유됩니다.
// ─────────────────────────────────────────────
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { readWorkbook, writeWorkbook } = require("./xlsx");
const { resolveInsideDir } = require("./security");

// 마지막 "ID" 열은 엑셀에서 숨김: 앱이 문제를 알아보는 번호라서, 내용을 고쳐도 같은 문제로 인식 (출제 기록 유지)
const COLUMNS = ["유형", "분류", "문제", "보기1", "보기2", "보기3", "보기4", "정답", "제한시간(초)", "사진·영상", "ID"];
const KEYS = ["type", "category", "question", "choice1", "choice2", "choice3", "choice4", "answer", "timeLimit", "media", "id"];
const WIDTHS = [10, 14, 50, 22, 22, 22, 22, 18, 12, 22, 12];
const ID_COLUMN = KEYS.indexOf("id");

// 머리글을 조금 다르게 써도 알아듣도록 (띄어쓰기·괄호·가운뎃점 무시)
const HEADER_ALIASES = {
  type: ["유형", "문제유형", "종류", "type"],
  category: ["분류", "카테고리", "주제", "category"],
  question: ["문제", "질문", "question"],
  choice1: ["보기1", "선택지1", "1번", "a"],
  choice2: ["보기2", "선택지2", "2번", "b"],
  choice3: ["보기3", "선택지3", "3번", "c"],
  choice4: ["보기4", "선택지4", "4번", "d"],
  answer: ["정답", "답", "answer"],
  timeLimit: ["제한시간", "시간", "제한시간초", "timelimit"],
  media: ["사진영상", "사진", "영상", "이미지", "미디어", "media"],
  id: ["id", "문제id"],
};

const TYPE_LABEL = { multiple: "객관식", ox: "OX", short: "주관식", balance: "밸런스" };
const TYPE_FROM_LABEL = {
  객관식: "multiple", "4지선다": "multiple", 선다형: "multiple", multiple: "multiple",
  ox: "ox", "o/x": "ox", ox퀴즈: "ox",
  주관식: "short", 단답형: "short", 단답: "short", short: "short",
  밸런스: "balance", 밸런스게임: "balance", balance: "balance",
};

const VIDEO_EXT = new Set([".mp4", ".webm", ".mov"]);
const MAX_SET_FILE_BYTES = 20 * 1024 * 1024;
const INVALID_NAME = /[\\/:*?"<>|\u0000-\u001F]/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

function normalizeHeader(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/\(.*?\)/g, "")
    .replace(/[\s·・._\-/]/g, "");
}

function parseOx(value) {
  const v = String(value ?? "").trim().toLowerCase();
  if (["o", "ㅇ", "○", "⭕", "오", "1", "true", "참", "맞다", "맞음"].includes(v)) return 1;
  if (["x", "×", "❌", "엑스", "2", "false", "거짓", "틀리다", "틀림"].includes(v)) return 2;
  return null;
}

function mediaUrlFromName(name) {
  const value = String(name ?? "").trim();
  if (!value) return { mediaUrl: "", mediaType: "" };
  if (/^https?:\/\//i.test(value)) {
    return { mediaUrl: value, mediaType: VIDEO_EXT.has(path.extname(value.split("?")[0]).toLowerCase()) ? "video" : "image" };
  }
  const file = path.basename(value);
  return {
    mediaUrl: `/uploads/${encodeURIComponent(file)}`,
    mediaType: VIDEO_EXT.has(path.extname(file).toLowerCase()) ? "video" : "image",
  };
}

function mediaNameFromUrl(url) {
  const value = String(url ?? "");
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  try {
    return decodeURIComponent(value.replace(/^\/uploads\//, ""));
  } catch {
    return value.replace(/^\/uploads\//, "");
  }
}

// 새 문제 ID (q + 무작위 10글자). 숫자로만 되면 엑셀이 숫자로 바꿀 수 있어서 q를 붙임
function newId() {
  return `q${crypto.randomBytes(5).toString("hex")}`;
}

// ID 칸이 비어 있는 줄(엑셀에서 직접 추가한 줄 등)의 임시 ID: 세트 이름 + 내용으로 계산
// → 앱에서 한 번 저장하면 이 값이 ID 칸에 기록되어 그다음부터는 내용을 고쳐도 유지됨
// (세트 이름을 넣어서, 다른 세트의 같은 문제와 ID가 겹치지 않게)
function contentId(quiz, setName = "") {
  const key = JSON.stringify([
    setName,
    quiz.quizType, quiz.question, quiz.choice1, quiz.choice2, quiz.choice3, quiz.choice4,
    quiz.correctAnswer, quiz.shortAnswer, quiz.category,
  ]);
  return crypto.createHash("sha1").update(key).digest("hex").slice(0, 10);
}

// 엑셀 한 줄 → 문제 (normalize: server.js의 normalizeQuizInput)
function rowToQuiz(cells, normalize) {
  const get = (key) => String(cells[key] ?? "").trim();

  let quizType = TYPE_FROM_LABEL[normalizeHeader(get("type"))] || null;
  const choices = [1, 2, 3, 4].map((n) => get(`choice${n}`));
  const answer = get("answer");

  // 유형을 비워두면 내용을 보고 추측
  if (!quizType) {
    if (get("type")) return { error: `알 수 없는 유형 "${get("type")}" (객관식·OX·주관식·밸런스 중 하나)` };
    if (choices.every(Boolean)) quizType = "multiple";
    else if (parseOx(answer) && !choices.some(Boolean)) quizType = "ox";
    else if (choices[0] && choices[1] && !answer) quizType = "balance";
    else if (answer) quizType = "short";
    else return { error: "유형을 알 수 없어요. 유형 칸을 채워주세요." };
  }

  const raw = {
    quizType,
    category: get("category"),
    question: get("question"),
    choice1: choices[0],
    choice2: choices[1],
    choice3: choices[2],
    choice4: choices[3],
    correctAnswer: 1,
    shortAnswer: "",
    timeLimit: Number(get("timeLimit")) || 0,
    ...mediaUrlFromName(get("media")),
  };

  if (quizType === "multiple") {
    const n = Number(answer.replace(/번$/, ""));
    if ([1, 2, 3, 4].includes(n)) raw.correctAnswer = n;
    else {
      const byText = choices.findIndex((c) => c && c === answer);
      if (byText < 0) return { error: `객관식 정답은 1~4 숫자로 적어주세요 (지금: "${answer}")` };
      raw.correctAnswer = byText + 1;
    }
  }

  if (quizType === "ox") {
    const ox = parseOx(answer);
    if (!ox) return { error: `OX 정답은 O 또는 X로 적어주세요 (지금: "${answer}")` };
    raw.correctAnswer = ox;
  }

  if (quizType === "short") raw.shortAnswer = answer;

  const { data, error } = normalize(raw);
  return error ? { error } : { quiz: data };
}

function quizToRow(quiz) {
  const type = quiz.quizType || "multiple";
  let answer = "";
  if (type === "multiple") answer = Number(quiz.correctAnswer);
  if (type === "ox") answer = Number(quiz.correctAnswer) === 1 ? "O" : "X";
  if (type === "short") answer = quiz.shortAnswer || "";

  const useChoices = type === "multiple" ? 4 : type === "balance" ? 2 : 0;

  return [
    TYPE_LABEL[type],
    quiz.category || "",
    quiz.question || "",
    useChoices >= 1 ? quiz.choice1 || "" : "",
    useChoices >= 2 ? quiz.choice2 || "" : "",
    useChoices >= 3 ? quiz.choice3 || "" : "",
    useChoices >= 4 ? quiz.choice4 || "" : "",
    answer,
    Number(quiz.timeLimit) > 0 ? Number(quiz.timeLimit) : "",
    mediaNameFromUrl(quiz.mediaUrl),
    quiz.id || "",
  ];
}

const GUIDE_ROWS = [
  ["항목", "적는 법"],
  ["유형", "객관식 · OX · 주관식 · 밸런스 중 하나 (칸을 누르면 목록에서 고를 수 있어요)"],
  ["분류", "자유롭게 (예: 응급처치, 넌센스). 비워도 돼요."],
  ["문제", "필수"],
  ["보기1~4", "객관식은 4개 모두, 밸런스는 보기1(A)·보기2(B)만, OX·주관식은 비워두세요."],
  ["정답", "객관식: 1~4 숫자 / OX: O 또는 X / 주관식: 정답 글자 (여러 개면 | 로 구분, 예: 회복자세|회복 자세) / 밸런스: 비워두세요"],
  ["제한시간(초)", "비우면 게임 설정의 기본 시간. 5~300"],
  ["사진·영상", "문제 폴더 안 media 폴더에 넣은 파일 이름 (예: heart.png). 비워도 돼요."],
  ["", ""],
  ["참고", "첫 번째 시트(문제)만 읽어요. 위 열 말고 다른 열을 추가하면 앱에서 저장할 때 지워질 수 있어요."],
  ["참고", "앱이 이해하지 못한 줄은 지우지 않고 그대로 두고, 문제 관리 화면에 몇 번째 줄인지 알려줘요."],
  ["ID (숨김 열)", "앱이 문제를 알아보는 번호예요. 지우거나 고치지 마세요. 새 줄을 추가할 때는 비워두면 앱이 채워요."],
];

function createQuizStore({ dir, normalize, onChange }) {
  const mediaDir = path.join(dir, "media");
  const trashDir = path.join(dir, "삭제된 세트");
  const cache = new Map();

  fs.mkdirSync(mediaDir, { recursive: true });

  // 세트 이름 → 파일 경로. 문제 폴더 밖을 가리키는 이름(../ 등)은 거부 (security.js)
  function fileOf(name) {
    const value = String(name ?? "");
    if (!value.trim() || value.length > 200) throw new Error("세트 이름이 올바르지 않아요.");
    try {
      return resolveInsideDir(dir, `${value}.xlsx`);
    } catch {
      throw new Error("세트 이름이 올바르지 않아요.");
    }
  }

  function checkName(name) {
    const value = String(name ?? "").trim();
    if (!value) return { error: "세트 이름을 입력하세요." };
    if (value.length > 40) return { error: "세트 이름은 40자 이하로 해주세요." };
    if (INVALID_NAME.test(value) || value.startsWith(".") || value.startsWith("~$") || value.endsWith(".") || RESERVED.test(value)) {
      return { error: '세트 이름에 \\ / : * ? " < > | 같은 기호는 쓸 수 없어요.' };
    }
    return { name: value };
  }

  function exists(name) {
    try {
      return fs.existsSync(fileOf(name));
    } catch {
      return false;
    }
  }

  // .xls(옛 엑셀), .csv 등은 읽지 못하므로 목록에 "저장 형식을 바꿔주세요"로 표시
  function listUnsupported() {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((f) => f.isFile() && /\.(xls|xlsm|xlsb|csv|ods)$/i.test(f.name) && !f.name.startsWith("~$"))
        .map((f) => f.name);
    } catch {
      return [];
    }
  }

  function listNames() {
    let files = [];
    try {
      files = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return files
      .filter((f) => f.isFile() && /\.xlsx$/i.test(f.name) && !f.name.startsWith("~$") && !f.name.startsWith("."))
      .map((f) => f.name.replace(/\.xlsx$/i, ""))
      .sort((a, b) => a.localeCompare(b, "ko"));
  }

  // 파일 읽기: 결과는 "문제 줄"과 "이해 못한 줄"을 순서대로 담은 entries
  function load(name) {
    const file = fileOf(name);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      throw new Error(`"${name}" 세트를 찾을 수 없어요.`);
    }

    const cached = cache.get(name);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.data;

    if (stat.size > MAX_SET_FILE_BYTES) {
      throw new Error(`"${name}" 파일이 너무 커요 (20MB 이하만 읽어요). 사진·영상은 엑셀에 넣지 말고 media 폴더에 넣어주세요.`);
    }

    let sheets;
    try {
      sheets = readWorkbook(fs.readFileSync(file));
    } catch (error) {
      if (error.code === "EBUSY" || error.code === "EPERM") {
        throw new Error(`"${name}" 파일을 다른 프로그램이 사용 중이에요. 잠시 후 다시 시도하세요.`);
      }
      throw new Error(`"${name}" 파일을 읽지 못했어요: ${error.message}`);
    }

    const entries = [];
    const warnings = [];

    // 문제가 든 시트 찾기: "문제" 시트 → 첫 줄에 "문제" 머리글이 있는 첫 시트 (시트 순서를 바꿔도 동작)
    const columnsOf = (rows) => {
      const header = (rows[0] || []).map(normalizeHeader);
      const colOf = {};
      for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
        const index = header.findIndex((h) => aliases.includes(h));
        if (index >= 0) colOf[key] = index;
      }
      return colOf;
    };
    const isEmpty = (rows) => rows.every((row) => row.every((cell) => !String(cell).trim()));
    const sheet =
      sheets.find((sh) => sh.name === "문제" && columnsOf(sh.rows).question !== undefined) ||
      sheets.find((sh) => columnsOf(sh.rows).question !== undefined);

    if (!sheet && !sheets.every((sh) => isEmpty(sh.rows))) {
      throw new Error(`"${name}" 파일 첫 줄에 머리글(유형, 문제, 정답 …)이 필요해요.`);
    }

    const rows = sheet ? sheet.rows : [];

    if (rows.length > 0) {
      const colOf = columnsOf(rows);

      const seen = new Map();
      rows.slice(1).forEach((row, i) => {
        const cells = {};
        for (const key of KEYS) cells[key] = colOf[key] !== undefined ? row[colOf[key]] ?? "" : "";
        // 빈 줄 (엑셀에서 내용만 지워 숨은 ID만 남은 줄도 빈 줄로 봄)
        if (KEYS.every((k) => k === "id" || !String(cells[k]).trim())) return;

        const { quiz, error } = rowToQuiz(cells, normalize);
        const rowNumber = i + 2;

        if (error) {
          warnings.push({ row: rowNumber, message: error });
          entries.push({ raw: KEYS.map((k) => cells[k]) });
          return;
        }

        // 엑셀에 저장된 ID가 있으면 그대로, 없으면 임시 ID
        const savedId = String(cells.id ?? "").trim();
        const base = /^[A-Za-z0-9_-]{1,40}$/.test(savedId) ? savedId : contentId(quiz, name);
        const n = (seen.get(base) || 0) + 1;
        seen.set(base, n);
        quiz.id = n === 1 ? base : `${base}-${n}`;
        quiz.setName = name;
        quiz.row = rowNumber;

        if (quiz.mediaUrl.startsWith("/uploads/") && !fs.existsSync(path.join(mediaDir, mediaNameFromUrl(quiz.mediaUrl)))) {
          warnings.push({ row: rowNumber, message: `사진·영상 "${mediaNameFromUrl(quiz.mediaUrl)}"을 media 폴더에서 찾을 수 없어요.` });
        }

        // Cloudflare 주소(https)로 들어온 참가자 화면에서는 http:// 사진·영상을 브라우저가 막음
        if (/^http:\/\//i.test(quiz.mediaUrl)) {
          warnings.push({ row: rowNumber, message: "http:// 주소의 사진·영상은 Cloudflare로 접속한 휴대폰에서 안 보여요. https:// 주소나 media 폴더 파일을 쓰세요." });
        }

        entries.push({ quiz });
      });
    }

    const data = { entries, warnings, quizzes: entries.filter((e) => e.quiz).map((e) => e.quiz) };
    cache.set(name, { mtimeMs: stat.mtimeMs, size: stat.size, data });
    return data;
  }

  function workbookOf(entries) {
    const rows = [COLUMNS, ...entries.map((e) => (e.quiz ? quizToRow(e.quiz) : e.raw))];
    return writeWorkbook([
      { name: "문제", rows, header: true, widths: WIDTHS, hiddenColumns: [ID_COLUMN], textColumns: true, validations: [{ col: 0, list: Object.values(TYPE_LABEL) }] },
      { name: "작성법", rows: GUIDE_ROWS, header: true, widths: [14, 110] },
    ]);
  }

  function save(name, entries) {
    const buffer = workbookOf(entries);

    // 임시 파일에 다 쓴 다음 바꿔치기 → 저장 도중 꺼져도 원래 파일이 깨지지 않음
    const target = fileOf(name);
    const temp = path.join(dir, `.${crypto.randomBytes(4).toString("hex")}.tmp`);
    try {
      fs.writeFileSync(temp, buffer);
      fs.renameSync(temp, target);
    } catch (error) {
      try {
        fs.unlinkSync(temp);
      } catch {
        // 임시 파일이 없으면 무시
      }
      if (["EBUSY", "EPERM", "EACCES"].includes(error.code)) {
        throw new Error(`엑셀에서 "${name}" 파일이 열려 있어서 저장할 수 없어요. 엑셀을 닫고 다시 시도하세요.`);
      }
      throw new Error(`"${name}" 파일을 저장하지 못했어요: ${error.message}`);
    }

    cache.delete(name);
    if (onChange) onChange();
  }

  return {
    dir,
    mediaDir,
    checkName,
    exists,

    list() {
      const sets = listNames().map((name) => {
        try {
          const { quizzes, warnings } = load(name);
          return { name, count: quizzes.length, warnings: warnings.length };
        } catch (error) {
          return { name, count: 0, warnings: 0, error: error.message };
        }
      });
      const unsupported = listUnsupported().map((file) => ({
        file,
        message: `"${file}"은(는) 읽을 수 없는 형식이에요. 엑셀에서 [다른 이름으로 저장 → Excel 통합 문서(*.xlsx)]로 저장해 주세요.`,
      }));
      return { sets, unsupported };
    },

    get(name) {
      const { quizzes, warnings } = load(name);
      return { quizzes, warnings };
    },

    create(name) {
      const checked = checkName(name);
      if (checked.error) throw new Error(checked.error);
      if (exists(checked.name)) throw new Error("같은 이름의 세트가 이미 있어요.");
      save(checked.name, []);
      return checked.name;
    },

    rename(name, newName) {
      const checked = checkName(newName);
      if (checked.error) throw new Error(checked.error);
      if (!exists(name)) throw new Error(`"${name}" 세트를 찾을 수 없어요.`);
      // 윈도우는 대소문자만 다른 이름을 같은 파일로 보므로, 대소문자만 바꾸는 건 허용
      const sameIgnoringCase = checked.name.toLowerCase() === String(name).toLowerCase();
      if (!sameIgnoringCase && exists(checked.name)) throw new Error("같은 이름의 세트가 이미 있어요.");
      try {
        fs.renameSync(fileOf(name), fileOf(checked.name));
      } catch (error) {
        throw new Error(
          ["EBUSY", "EPERM", "EACCES"].includes(error.code)
            ? `엑셀에서 "${name}" 파일이 열려 있어서 이름을 바꿀 수 없어요.`
            : error.message
        );
      }
      cache.delete(name);
      if (onChange) onChange();
      return checked.name;
    },

    remove(name) {
      if (!exists(name)) throw new Error(`"${name}" 세트를 찾을 수 없어요.`);
      fs.mkdirSync(trashDir, { recursive: true });
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      try {
        fs.renameSync(fileOf(name), path.join(trashDir, `${name} (${stamp}).xlsx`));
      } catch (error) {
        throw new Error(
          ["EBUSY", "EPERM", "EACCES"].includes(error.code)
            ? `엑셀에서 "${name}" 파일이 열려 있어서 삭제할 수 없어요.`
            : error.message
        );
      }
      cache.delete(name);
      if (onChange) onChange();
    },

    addQuiz(name, quiz) {
      const { entries } = load(name);
      save(name, [...entries, { quiz: { ...quiz, id: newId() } }]);
    },

    updateQuiz(name, id, quiz) {
      const { entries } = load(name);
      const index = entries.findIndex((e) => e.quiz && e.quiz.id === id);
      if (index < 0) throw new Error("그 사이 파일이 바뀌어서 문제를 찾을 수 없어요. 목록을 새로고침해 주세요.");
      const next = [...entries];
      next[index] = { quiz: { ...quiz, id } }; // 내용을 고쳐도 ID는 그대로 → 출제 기록 유지
      save(name, next);
    },

    deleteQuiz(name, id) {
      const { entries } = load(name);
      const index = entries.findIndex((e) => e.quiz && e.quiz.id === id);
      if (index < 0) throw new Error("그 사이 파일이 바뀌어서 문제를 찾을 수 없어요. 목록을 새로고침해 주세요.");
      save(name, entries.filter((e, i) => i !== index));
    },

    // 게임용: 여러 세트의 문제를 합쳐서 (비어 있으면 전체 세트)
    // - 세트를 골랐으면: 고른 세트 중 하나라도 못 읽으면 이유를 알려줌
    // - 전체 출제면: 못 읽는 파일은 건너뛰고 나머지로 진행 (파일 하나 때문에 게임이 막히지 않게)
    collect(names) {
      const chosen = Boolean(names && names.length);
      const targets = chosen ? names : listNames();
      const quizzes = [];
      const skipped = [];
      for (const name of targets) {
        if (!exists(name)) continue;
        try {
          quizzes.push(...load(name).quizzes);
        } catch (error) {
          if (chosen) throw error;
          skipped.push(name);
        }
      }
      return { quizzes, skipped };
    },

    // 팀원에게 나눠줄 빈 양식: 유형별 예시 4줄 + 작성법 시트 (ID 칸은 비워둠 → 앱이 저장할 때 채움)
    templateBuffer() {
      const example = (quiz) => ({ raw: quizToRow({ ...quiz, id: "" }) });
      return workbookOf([
        example({ quizType: "multiple", category: "응급처치", question: "의식이 없는 사람을 발견했을 때 가장 먼저 할 일은?", choice1: "물을 먹인다", choice2: "119에 신고하고 도움을 요청한다", choice3: "흔들어 깨운다", choice4: "그대로 둔다", correctAnswer: 2 }),
        example({ quizType: "ox", category: "화재", question: "불이 나면 엘리베이터로 대피한다.", correctAnswer: 2, timeLimit: 15 }),
        example({ quizType: "short", category: "응급처치", question: "의식은 없지만 숨을 쉬는 사람을 옆으로 눕히는 자세는?", shortAnswer: "회복자세|회복 자세" }),
        example({ quizType: "balance", category: "밸런스", question: "수련회 첫날 밤에 하고 싶은 것은?", choice1: "레크리에이션", choice2: "일찍 자기" }),
      ]);
    },

    // v3.0.x까지 DB에 있던 문제를 "기존 문제" 세트로 옮김 (한 번만)
    importLegacy(name, quizzes) {
      if (exists(name)) return false;
      save(
        name,
        quizzes.map((q) => ({ quiz: { ...q, id: newId() } }))
      );
      return true;
    },
  };
}

module.exports = { createQuizStore, COLUMNS, quizToRow, rowToQuiz, mediaUrlFromName };
