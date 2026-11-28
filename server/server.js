const express = require("express");
const http = require("http");
const cors = require("cors");
const { Server } = require("socket.io");
const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const multer = require("multer");
const { createQuizStore } = require("./quizSets");
const { recordQuizResult, buildStats, buildResultWorkbook, resultFileName } = require("./results");
const { teamName, isValidTeam, smallestTeam, assignMissingTeams, getTeamRanking } = require("./teams");
const { createRoomPersistence } = require("./persist");
const {
  getAdminPin,
  changeAdminPin,
  joinLockMessage,
  recordJoinFail,
  isLocalRequest,
  isLauncherRequest,
  rejectLauncherRequest,
  clientIp,
  isAdminHttp,
  isValidAdminToken,
  tryAdminPin,
  applyHttpSecurity,
  socketAllowRequest,
  looksLikeMedia,
} = require("./security");

// ─────────────────────────────────────────────
// 데이터 위치
// v2와 같은 위치(%APPDATA%\SAFETY QUIZ)를 그대로 써서 기존 문제가 유지됩니다.
// 런처는 QUIZLIVE_DATA_DIR 환경변수로 같은 경로를 넘겨줍니다.
// ─────────────────────────────────────────────
const dataDir =
  process.env.QUIZLIVE_DATA_DIR ||
  path.join(
    process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
    "SAFETY QUIZ"
  );

const dbPath = path.join(dataDir, "quizlive.db");
// v3.0.x까지 사진·영상을 두던 곳 (지금은 문제 폴더의 media로 옮겨서 사용, 예전 파일도 계속 제공)
const uploadDir = path.join(dataDir, "uploads");

// 문제 세트(엑셀 파일)가 모이는 문제 폴더
// 1) 런처가 QUIZLIVE_SETS_DIR로 알려준 위치
// 2) 런처 없이 서버만 켠 경우(개발 중): 런처가 기록해 둔 위치 (launcher-settings.json)
// 3) 둘 다 없으면 데이터 폴더 안
// → 런처로 켜든 서버만 켜든 항상 같은 폴더를 쓰도록 (다르면 기존 문제가 엉뚱한 폴더로 옮겨질 수 있음)
function resolveSetsDir() {
  if (process.env.QUIZLIVE_SETS_DIR) return process.env.QUIZLIVE_SETS_DIR;
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "launcher-settings.json"), "utf8")).setsDir;
    if (saved) return saved;
  } catch {
    // 런처를 한 번도 안 켰으면 없음
  }
  return path.join(dataDir, "문제세트");
}

const setsDir = resolveSetsDir();
const mediaDir = path.join(setsDir, "media");

fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(uploadDir, { recursive: true });
fs.mkdirSync(mediaDir, { recursive: true });

const db = new Database(dbPath);

// ─────────────────────────────────────────────
// Express / Socket.IO
// ─────────────────────────────────────────────
const app = express();
applyHttpSecurity(app, cors); // 보안 헤더 · 다른 웹사이트 요청 차단 (security.js)
app.use(express.json({ limit: "1mb" }));

const server = http.createServer(app);

const io = new Server(server, {
  allowRequest: socketAllowRequest, // 다른 웹사이트에서 온 소켓 연결 거부 (security.js)
  maxHttpBufferSize: 1e6,
  pingInterval: 20000,
  pingTimeout: 25000,
});

app.use("/uploads", express.static(mediaDir));
app.use("/uploads", express.static(uploadDir));

// ─────────────────────────────────────────────
// 파일 업로드
// ─────────────────────────────────────────────
const ALLOWED_MEDIA = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/gif": [".gif"],
  "image/webp": [".webp"],
  "video/mp4": [".mp4"],
  "video/webm": [".webm"],
  "video/quicktime": [".mov"],
};

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, mediaDir),
    filename: (req, file, cb) => {
      const allowedExt = ALLOWED_MEDIA[file.mimetype] || [];
      const ext = path.extname(file.originalname).toLowerCase();
      const finalExt = allowedExt.includes(ext) ? ext : allowedExt[0] || "";
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${finalExt}`);
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MEDIA[file.mimetype]) {
      cb(new Error("이미지 또는 동영상 파일만 업로드할 수 있습니다."));
      return;
    }
    cb(null, true);
  },
});

app.post(
  "/api/upload",
  (req, res, next) => {
    if (!isAdminHttp(req)) {
      res.status(403).json({ success: false, message: "관리자만 파일을 올릴 수 있습니다." });
      return;
    }
    next();
  },
  (req, res) => {
    upload.single("file")(req, res, (error) => {
      if (error) {
        const message =
          error.code === "LIMIT_FILE_SIZE"
            ? "파일이 너무 큽니다. 100MB 이하로 올려주세요."
            : error.message || "파일 업로드에 실패했습니다.";
        res.status(400).json({ success: false, message });
        return;
      }

      if (!req.file) {
        res.status(400).json({ success: false, message: "업로드된 파일이 없습니다." });
        return;
      }

      // 브라우저가 알려준 형식만 믿지 않고 파일 앞부분으로 실제 종류를 확인
      if (!looksLikeMedia(req.file.path, req.file.mimetype)) {
        fs.rmSync(req.file.path, { force: true });
        res.status(400).json({ success: false, message: "이미지 또는 동영상 파일이 아닙니다." });
        return;
      }

      res.json({
        success: true,
        mediaUrl: `/uploads/${req.file.filename}`,
        mediaType: req.file.mimetype.startsWith("video/") ? "video" : "image",
      });
    });
  }
);

// ─────────────────────────────────────────────
// DB
// ─────────────────────────────────────────────
db.prepare(`
  CREATE TABLE IF NOT EXISTS quizzes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question TEXT NOT NULL,
    choice1 TEXT NOT NULL,
    choice2 TEXT NOT NULL,
    choice3 TEXT NOT NULL,
    choice4 TEXT NOT NULL,
    correctAnswer INTEGER NOT NULL,
    createdAt TEXT DEFAULT CURRENT_TIMESTAMP
  )
`).run();

function addColumnIfNotExists(tableName, columnName, columnDefinition) {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (!columns.some((column) => column.name === columnName)) {
    db.prepare(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`).run();
  }
}

addColumnIfNotExists("quizzes", "quizType", "TEXT DEFAULT 'multiple'");
addColumnIfNotExists("quizzes", "shortAnswer", "TEXT DEFAULT ''");
addColumnIfNotExists("quizzes", "category", "TEXT DEFAULT ''");
addColumnIfNotExists("quizzes", "mediaUrl", "TEXT DEFAULT ''");
addColumnIfNotExists("quizzes", "mediaType", "TEXT DEFAULT ''");
addColumnIfNotExists("quizzes", "timeLimit", "INTEGER DEFAULT 0");

db.prepare(`
  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )
`).run();

const QUIZ_TYPES = ["multiple", "ox", "short", "balance"];

const DEFAULT_SETTINGS = {
  questionTime: 20,
  maxPlayers: 30,
  allowLateJoin: true,
  allowDuplicateNicknames: true,
  autoReveal: false, // 제한시간이 끝나면 자동으로 정답 공개
  autoRevealDelay: 3, // 시간 종료 후 몇 초 뒤에 공개할지
  autoNext: false,
  autoNextDelay: 5,
  baseScore: 100,
  speedBonusEnabled: false,
  speedBonusMax: 50,
  noSubmitPenaltyEnabled: false,
  noSubmitPenalty: 20,
  randomQuestionOrder: false,
  questionLimit: 0,
  excludeUsedQuestions: false,
  resetUsedQuestionsOnLobby: false,
  setNames: [], // 출제할 문제 세트 (비어 있으면 전체)
  teamMode: false, // 팀전: 참가자가 조를 골라 조별 평균 점수로도 순위
  teamCount: 4,
};

function loadSavedGameSettings() {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get("gameSettings");
  if (!row) return { ...DEFAULT_SETTINGS };

  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(row.value) };
  } catch (error) {
    console.error("저장된 게임 설정을 읽지 못했습니다:", error);
    return { ...DEFAULT_SETTINGS };
  }
}

function saveGameSettings(settings) {
  db.prepare(`
    INSERT INTO app_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run("gameSettings", JSON.stringify(settings));
}

let savedGameSettings = loadSavedGameSettings();

// 관리자 화면들에 "세트가 바뀌었어요" 알림 (짧은 시간에 여러 번 바뀌면 한 번만)
let setsChangedTimer = null;
function notifySetsChanged() {
  clearTimeout(setsChangedTimer);
  setsChangedTimer = setTimeout(() => {
    Object.values(rooms).forEach((room) => clearPreparedList(room));
    for (const [, client] of io.of("/").sockets) {
      if (client.data.isAdmin) client.emit("setsChanged");
    }
  }, 300);
}

// quizStore는 normalizeQuizInput을 쓰므로 함수 선언(호이스팅) 덕분에 여기서 만들어도 됩니다.
const quizStore = createQuizStore({ dir: setsDir, normalize: normalizeQuizInput, onChange: notifySetsChanged });

// v3.0.x까지 DB에 있던 문제와 사진을 한 번만 문제 폴더로 옮깁니다 (DB 원본은 그대로 둠)
(function migrateLegacyQuizzes() {
  const done = db.prepare("SELECT value FROM app_settings WHERE key = ?").get("migratedToSets");
  if (done) return;

  try {
    const legacy = getAllQuizzes().map((q) => ({
      ...q,
      correctAnswer: Number(q.correctAnswer) || 1,
      timeLimit: Number(q.timeLimit) || 0,
    }));
    if (legacy.length > 0) {
      // 예전 백업을 복원한 경우 "기존 문제"가 이미 있을 수 있어서 빈 이름을 찾음
      let name = "기존 문제";
      for (let n = 2; quizStore.exists(name); n += 1) name = `기존 문제 ${n}`;
      quizStore.importLegacy(name, legacy);
      console.log(`기존 문제 ${legacy.length}개를 "${name}" 세트로 옮겼습니다.`);
    }

    for (const file of fs.readdirSync(uploadDir)) {
      const target = path.join(mediaDir, file);
      if (!fs.existsSync(target)) fs.copyFileSync(path.join(uploadDir, file), target);
    }

    db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)").run("migratedToSets", "1");
  } catch (error) {
    console.error("기존 문제 옮기기 실패 (다음 실행 때 다시 시도):", error);
  }
})();

// 엑셀에서 직접 고치거나 클라우드 동기화로 파일이 바뀌면 화면 새로고침
try {
  const watcher = fs.watch(setsDir, (event, file) => {
    if (file && /\.(xlsx|xls|xlsm|csv)$/i.test(file) && !file.startsWith("~$")) notifySetsChanged();
  });
  // 폴더가 지워지거나 네트워크 드라이브가 끊겨도 서버가 꺼지지 않게
  watcher.on("error", (error) => console.error("문제 폴더 감시 중단:", error.message));
} catch (error) {
  console.error("문제 폴더 감시를 시작하지 못했습니다:", error.message);
}

function getAllQuizzes() {
  return db.prepare("SELECT * FROM quizzes ORDER BY id ASC").all();
}

// ─────────────────────────────────────────────
// 문제 검증
// ─────────────────────────────────────────────
function cleanText(value, max = 500) {
  return String(value ?? "").trim().slice(0, max);
}

function normalizeQuizInput(quiz = {}) {
  const quizType = QUIZ_TYPES.includes(quiz.quizType) ? quiz.quizType : "multiple";
  const question = cleanText(quiz.question, 1000);

  if (!question) return { error: "문제를 입력하세요." };

  const mediaUrl = cleanText(quiz.mediaUrl, 300);
  const isUpload = /^\/uploads\/[^/\\]+$/.test(mediaUrl) && !mediaUrl.includes("..");
  if (mediaUrl && !isUpload && !/^https?:\/\//.test(mediaUrl)) {
    return { error: "시각자료 주소가 올바르지 않습니다." };
  }

  const timeLimit = Number(quiz.timeLimit) || 0;
  if (timeLimit !== 0 && (timeLimit < 5 || timeLimit > 300)) {
    return { error: "문제별 제한시간은 5초~300초 사이로 입력하세요. (0 = 기본값)" };
  }

  const data = {
    category: cleanText(quiz.category, 40),
    quizType,
    mediaUrl,
    mediaType: ["image", "video"].includes(quiz.mediaType) ? quiz.mediaType : "",
    question,
    choice1: "",
    choice2: "",
    choice3: "",
    choice4: "",
    correctAnswer: 1,
    shortAnswer: "",
    timeLimit: Math.round(timeLimit),
  };

  if (quizType === "multiple") {
    data.choice1 = cleanText(quiz.choice1, 200);
    data.choice2 = cleanText(quiz.choice2, 200);
    data.choice3 = cleanText(quiz.choice3, 200);
    data.choice4 = cleanText(quiz.choice4, 200);
    if (!data.choice1 || !data.choice2 || !data.choice3 || !data.choice4) {
      return { error: "객관식 보기를 모두 입력하세요." };
    }
    const answer = Number(quiz.correctAnswer);
    if (![1, 2, 3, 4].includes(answer)) return { error: "정답 번호를 선택하세요." };
    data.correctAnswer = answer;
  }

  if (quizType === "ox") {
    data.choice1 = "O";
    data.choice2 = "X";
    const answer = Number(quiz.correctAnswer);
    if (![1, 2].includes(answer)) return { error: "O 또는 X 정답을 선택하세요." };
    data.correctAnswer = answer;
  }

  if (quizType === "balance") {
    data.choice1 = cleanText(quiz.choice1, 200);
    data.choice2 = cleanText(quiz.choice2, 200);
    if (!data.choice1 || !data.choice2) {
      return { error: "밸런스게임 선택지 A와 B를 모두 입력하세요." };
    }
    data.correctAnswer = 0;
  }

  if (quizType === "short") {
    data.shortAnswer = cleanText(quiz.shortAnswer, 500);
    if (!data.shortAnswer) return { error: "주관식 정답을 입력하세요." };
  }

  return { data };
}

// ─────────────────────────────────────────────
// 채점
// ─────────────────────────────────────────────
function normalizeTextAnswer(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFC")
    .replace(/[\s.,!?·~'"`()[\]{}<>\-_/\\:;]/g, "");
}

// 주관식 정답은 | 또는 줄바꿈으로 여러 개를 등록할 수 있습니다.
// 띄어쓰기·문장부호·대소문자는 무시하고 비교합니다.
function getAcceptedAnswers(shortAnswer) {
  return String(shortAnswer ?? "")
    .split(/[|\n]/)
    .map(normalizeTextAnswer)
    .filter(Boolean);
}

function checkAnswer(quiz, selectedAnswer) {
  const quizType = quiz.quizType || "multiple";

  if (quizType === "balance") return null;

  if (quizType === "short") {
    const given = normalizeTextAnswer(selectedAnswer);
    return Boolean(given) && getAcceptedAnswers(quiz.shortAnswer).includes(given);
  }

  return Number(selectedAnswer) === Number(quiz.correctAnswer);
}

// ─────────────────────────────────────────────
// 방 / 게임 상태
// ─────────────────────────────────────────────
const rooms = {};

// 연결이 끊긴 사람을 얼마나 기다렸다가 내보낼지
// - 대기실·최종 결과: 참가자 90초, 방장 3분
// - 게임 진행 중: 최대 30분까지 자리를 유지 (휴대폰 화면이 꺼져도 점수가 사라지지 않도록)
const PLAYER_RECONNECT_GRACE_MS = Number(process.env.QUIZLIVE_PLAYER_GRACE_MS) || 90 * 1000;
const HOST_RECONNECT_GRACE_MS = Number(process.env.QUIZLIVE_HOST_GRACE_MS) || 3 * 60 * 1000;
const MAX_ABSENT_DURING_GAME_MS = 30 * 60 * 1000;
const SUBMIT_GRACE_MS = 800;

function makeRoomCode() {
  for (let i = 0; i < 50; i += 1) {
    const code = String(crypto.randomInt(100000, 1000000));
    if (!rooms[code]) return code;
  }
  throw new Error("방 코드를 만들 수 없습니다.");
}

function cleanNickname(nickname) {
  return String(nickname ?? "").replace(/\s+/g, " ").trim().slice(0, 16);
}

function cleanClientKey(key) {
  const value = String(key ?? "");
  return /^[A-Za-z0-9_-]{8,64}$/.test(value) ? value : null;
}

function normalizeNickname(nickname) {
  return cleanNickname(nickname).toLowerCase();
}

function getPlayers(room) {
  return room.users.filter((user) => user.role === "player");
}

function publicUser(user) {
  return {
    id: user.id,
    nickname: user.nickname,
    role: user.role,
    score: user.score,
    submitted: user.submitted,
    connected: user.connected,
    team: user.team ?? null,
  };
}

function publicUsers(room) {
  return room.users.map(publicUser);
}

// 점수가 같으면 같은 등수, 다음 사람은 바로 다음 등수 (예: 100, 100, 80점 → 1위, 1위, 2위)
function getRanking(room) {
  const sorted = getPlayers(room)
    .map(publicUser)
    .sort((a, b) => b.score - a.score || a.nickname.localeCompare(b.nickname, "ko"));

  let rank = 0;
  return sorted.map((user, index) => {
    if (index === 0 || user.score !== sorted[index - 1].score) rank += 1;
    return { ...user, rank, teamName: user.team ? teamName(user.team) : "" };
  });
}

// user.id  : 화면에 보여주고 다른 사람에게도 전송되는 공개 ID
// user.key : 그 사람의 브라우저만 아는 비밀 키 (재접속할 때 본인 확인용)
// v3.0.0에서는 비밀 키를 ID로 그대로 써서, 참가자가 방장의 키를 보고
// 방장 자리를 빼앗을 수 있었습니다. 키는 절대 다른 사람에게 보내지 않습니다.
function makePublicId() {
  return crypto.randomBytes(6).toString("hex");
}

function findUser(room, userId) {
  return room.users.find((user) => user.id === userId);
}

function findUserByKey(room, key) {
  return room.users.find((user) => user.key === key);
}

function getSocket(socketId) {
  return socketId ? io.of("/").sockets.get(socketId) : null;
}

function broadcastUsers(roomCode) {
  const room = rooms[roomCode];
  if (room) io.to(roomCode).emit("updateUsers", publicUsers(room));
}

// 자동 정답 공개·자동 다음 문제 예약을 모두 취소
function clearAutoNextTimer(room) {
  if (room.autoNextTimer) {
    clearTimeout(room.autoNextTimer);
    room.autoNextTimer = null;
  }
  if (room.autoRevealTimer) {
    clearTimeout(room.autoRevealTimer);
    room.autoRevealTimer = null;
  }
}

function shuffleArray(array) {
  const copied = [...array];
  for (let i = copied.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [copied[i], copied[j]] = [copied[j], copied[i]];
  }
  return copied;
}

function makeGameQuizList(allQuizzes, settings, usedQuizIds = []) {
  let quizList = [...allQuizzes];

  if (settings.excludeUsedQuestions) {
    const usedSet = new Set(usedQuizIds.map(String));
    quizList = quizList.filter((quiz) => !usedSet.has(String(quiz.id)));
  }

  if (settings.randomQuestionOrder) quizList = shuffleArray(quizList);

  const limit = Number(settings.questionLimit) || 0;
  if (limit > 0) quizList = quizList.slice(0, limit);

  // 게임 중 문제를 수정·삭제해도 진행 중인 게임은 영향받지 않도록 복사본 사용
  return quizList.map((quiz) => ({ ...quiz }));
}

function getQuizTime(quiz, room) {
  const own = Number(quiz.timeLimit) || 0;
  return own > 0 ? own : room.settings.questionTime;
}

function getSafeQuiz(room) {
  const quiz = room.quizList[room.currentQuizIndex];

  return {
    id: quiz.id,
    quizType: quiz.quizType || "multiple",
    category: quiz.category || "",
    mediaUrl: quiz.mediaUrl || "",
    mediaType: quiz.mediaType || "",
    question: quiz.question,
    choice1: quiz.choice1,
    choice2: quiz.choice2,
    choice3: quiz.choice3,
    choice4: quiz.choice4,
    quizNumber: room.currentQuizIndex + 1,
    totalQuiz: room.quizList.length,
    timeLimit: room.currentTimeLimit,
    endsAt: room.currentQuizEndAt,
    autoRevealAt: room.autoRevealAt || null,
  };
}

// 클라이언트가 자기 시계와 서버 시계 차이를 보정할 수 있도록 serverNow를 함께 보냅니다.
function quizPayload(room) {
  return { ...room.currentQuiz, serverNow: Date.now() };
}

function startCurrentQuiz(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  const quiz = room.quizList[room.currentQuizIndex];
  if (!quiz) return;

  if (!room.usedQuizIds.some((id) => String(id) === String(quiz.id))) {
    room.usedQuizIds.push(quiz.id);
  }

  clearAutoNextTimer(room);

  room.phase = "quiz";
  room.answers = {};
  room.penalties = {};
  room.penaltyApplied = false;
  room.currentTimeLimit = getQuizTime(quiz, room);
  room.currentQuizStartedAt = Date.now();
  room.currentQuizEndAt = room.currentQuizStartedAt + room.currentTimeLimit * 1000;

  room.users.forEach((user) => {
    user.submitted = false;
  });

  // 자동 정답 공개: 제한시간이 끝나고 설정한 초가 지나면 정답 공개
  // (늦게 도착한 답안을 받아주는 여유 시간보다 빨리 공개하지는 않음)
  room.autoRevealAt = null;
  if (room.settings.autoReveal) {
    const waitMs = Math.max(room.settings.autoRevealDelay * 1000, SUBMIT_GRACE_MS);
    room.autoRevealAt = room.currentQuizEndAt + waitMs;
    const quizIndex = room.currentQuizIndex;
    room.autoRevealTimer = setTimeout(() => {
      const latest = rooms[roomCode];
      if (!latest || latest.phase !== "quiz" || latest.currentQuizIndex !== quizIndex) return;
      try {
        revealCurrentQuiz(roomCode);
      } catch (error) {
        console.error("자동 정답 공개 오류", error);
      }
    }, room.autoRevealAt - Date.now());
  }

  room.currentQuiz = getSafeQuiz(room);

  io.to(roomCode).emit("updateQuizUsage", room.usedQuizIds);
  broadcastUsers(roomCode);
  io.to(roomCode).emit("showQuiz", quizPayload(room));
}

function applyNoSubmitPenalty(room, quiz) {
  if (room.penaltyApplied) return;
  room.penaltyApplied = true;
  room.penalties = {};

  if (!room.settings.noSubmitPenaltyEnabled) return;
  if ((quiz.quizType || "multiple") === "balance") return;

  const penalty = Number(room.settings.noSubmitPenalty) || 0;
  if (penalty <= 0) return;

  getPlayers(room).forEach((user) => {
    if (!room.answers[user.id]) {
      room.penalties[user.id] = penalty;
      user.score = Math.max(0, user.score - penalty);
    }
  });
}

function getResultData(room) {
  const quiz = room.quizList[room.currentQuizIndex];
  if (!quiz) return null;

  const answerStats = { 1: 0, 2: 0, 3: 0, 4: 0 };

  Object.values(room.answers).forEach((answer) => {
    if (typeof answer.selectedAnswer === "number" && answerStats[answer.selectedAnswer] !== undefined) {
      answerStats[answer.selectedAnswer] += 1;
    }
  });

  const users = getPlayers(room).map((user) => {
    const answer = room.answers[user.id];
    return {
      id: user.id,
      nickname: user.nickname,
      score: user.score,
      connected: user.connected,
      submitted: Boolean(answer),
      selectedAnswer: answer ? answer.selectedAnswer : null,
      isCorrect: answer ? answer.isCorrect : false,
      earnedScore: answer ? answer.earnedScore : 0,
      speedBonus: answer ? answer.speedBonus : 0,
      penaltyScore: room.penalties[user.id] || 0,
    };
  });

  return {
    quizNumber: room.currentQuizIndex + 1,
    totalQuiz: room.quizList.length,
    quizType: quiz.quizType || "multiple",
    category: quiz.category || "",
    mediaUrl: quiz.mediaUrl || "",
    mediaType: quiz.mediaType || "",
    question: quiz.question,
    shortAnswer: (quiz.shortAnswer || "").split(/[|\n]/)[0].trim(),
    choice1: quiz.choice1,
    choice2: quiz.choice2,
    choice3: quiz.choice3,
    choice4: quiz.choice4,
    correctAnswer: quiz.correctAnswer,
    answerStats,
    users,
    ranking: getRanking(room),
    teamRanking: getTeamRanking(room, getPlayers(room)),
    isLastQuiz: room.currentQuizIndex >= room.quizList.length - 1,
    autoNext: room.settings.autoNext,
    autoNextDelay: room.settings.autoNextDelay,
    autoNextAt: room.autoNextAt || null,
    serverNow: Date.now(),
  };
}

function endGame(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  clearAutoNextTimer(room);
  room.phase = "final";
  room.gameStarted = false;
  room.currentQuiz = null;
  room.finalRanking = getRanking(room);
  room.finalTeamRanking = getTeamRanking(room, getPlayers(room));

  io.to(roomCode).emit("gameEnd", { ranking: room.finalRanking, teamRanking: room.finalTeamRanking });
}

// 정답 공개 (방장이 버튼을 눌렀을 때, 또는 자동 정답 공개 시간이 됐을 때)
function revealCurrentQuiz(roomCode) {
  const room = rooms[roomCode];
  if (!room || room.phase !== "quiz") return;

  const quiz = room.quizList[room.currentQuizIndex];
  room.phase = "result";

  // 점수는 정답 공개 때 더함 (제출 직후 점수가 바뀌면 정답 여부가 새어 나가므로)
  getPlayers(room).forEach((user) => {
    const answer = room.answers[user.id];
    if (answer) user.score += answer.earnedScore;
  });
  applyNoSubmitPenalty(room, quiz);
  recordQuizResult(room, quiz, getPlayers(room));

  clearAutoNextTimer(room);
  room.autoRevealAt = null;
  room.autoNextAt = null;

  if (room.settings.autoNext) {
    room.autoNextAt = Date.now() + room.settings.autoNextDelay * 1000;
    room.autoNextTimer = setTimeout(() => {
      try {
        moveToNextQuiz(roomCode);
      } catch (error) {
        console.error("자동 넘김 오류", error);
      }
    }, room.settings.autoNextDelay * 1000);
  }

  broadcastUsers(roomCode);
  io.to(roomCode).emit("showResult", getResultData(room));
}

function moveToNextQuiz(roomCode) {
  const room = rooms[roomCode];
  if (!room) return { success: false, message: "방이 존재하지 않습니다." };

  clearAutoNextTimer(room);
  room.autoNextAt = null;
  room.currentQuizIndex += 1;

  if (room.currentQuizIndex >= room.quizList.length) {
    endGame(roomCode);
    return { success: true, gameEnd: true };
  }

  startCurrentQuiz(roomCode);
  return { success: true, gameEnd: false };
}

function closeRoom(roomCode, message) {
  const room = rooms[roomCode];
  if (!room) return;

  clearAutoNextTimer(room);
  room.users.forEach((user) => clearTimeout(user.removeTimer));
  io.to(roomCode).emit("roomClosed", { message });
  io.in(roomCode).socketsLeave(roomCode);
  delete rooms[roomCode];
}

function scheduleRemoval(roomCode, userId) {
  const room = rooms[roomCode];
  const user = room && findUser(room, userId);
  if (!user) return;

  clearTimeout(user.removeTimer);

  const grace = user.role === "host" ? HOST_RECONNECT_GRACE_MS : PLAYER_RECONNECT_GRACE_MS;

  user.removeTimer = setTimeout(() => {
    const latestRoom = rooms[roomCode];
    const latestUser = latestRoom && findUser(latestRoom, userId);
    if (!latestUser || latestUser.connected) return;

    const absentMs = Date.now() - (latestUser.disconnectedAt || Date.now());

    // 게임 중이면 자리를 유지하고 다시 확인
    if (latestRoom.gameStarted && absentMs < MAX_ABSENT_DURING_GAME_MS) {
      scheduleRemoval(roomCode, userId);
      return;
    }

    removeUser(roomCode, userId);
  }, grace);
}

function removeUser(roomCode, userId) {
  const room = rooms[roomCode];
  if (!room) return;

  const user = findUser(room, userId);
  if (!user) return;

  clearTimeout(user.removeTimer);

  if (user.role === "host") {
    closeRoom(roomCode, "방장이 나가서 방이 종료되었습니다.");
    return;
  }

  room.users = room.users.filter((item) => item.id !== userId);
  delete room.answers[userId];
  broadcastUsers(roomCode);
}

// 접속 직후/재접속 시 현재 화면을 맞춰주기 위한 상태
function getRoomSnapshot(room, user) {
  return {
    roomCode: room.code,
    userId: user.id,
    nickname: user.nickname,
    isHost: user.role === "host",
    settings: room.settings,
    defaultSettings: DEFAULT_SETTINGS, // 게임 설정 화면의 "기본값으로" 버튼용 (화면에 기본값을 따로 두지 않도록)
    users: publicUsers(room),
    phase: room.phase,
    currentQuiz: room.phase === "quiz" && room.currentQuiz ? quizPayload(room) : null,
    // 정답 공개 전에 맞았는지(isCorrect)·점수가 새지 않도록 고른 답만 돌려줌
    myAnswer: room.answers[user.id] ? { selectedAnswer: room.answers[user.id].selectedAnswer } : null,
    result: room.phase === "result" ? getResultData(room) : null,
    ranking: room.phase === "final" ? room.finalRanking || getRanking(room) : null,
    teamRanking: room.phase === "final" ? room.finalTeamRanking || getTeamRanking(room, getPlayers(room)) : null,
  };
}

const SETTING_RULES = {
  questionTime: [5, 300, "제한시간은 5초 이상 300초 이하로 설정하세요."],
  maxPlayers: [1, 1000, "최대 참가자 수는 1명 이상 1000명 이하로 설정하세요."],
  autoRevealDelay: [0, 60, "자동 정답 공개 대기시간은 0초 이상 60초 이하로 설정하세요."],
  autoNextDelay: [1, 60, "자동 넘김 대기시간은 1초 이상 60초 이하로 설정하세요."],
  baseScore: [1, 10000, "문제당 점수는 1점 이상 10000점 이하로 설정하세요."],
  speedBonusMax: [0, 10000, "빠른 정답 추가점수는 0점 이상 10000점 이하로 설정하세요."],
  noSubmitPenalty: [0, 10000, "미제출 감점은 0점 이상 10000점 이하로 설정하세요."],
  questionLimit: [0, 300, "출제 문제 수는 0개 이상 300개 이하로 설정하세요."],
  teamCount: [2, 10, "조 수는 2개 이상 10개 이하로 설정하세요."],
};

const BOOLEAN_SETTINGS = [
  "allowLateJoin",
  "allowDuplicateNicknames",
  "autoReveal",
  "autoNext",
  "speedBonusEnabled",
  "noSubmitPenaltyEnabled",
  "randomQuestionOrder",
  "excludeUsedQuestions",
  "resetUsedQuestionsOnLobby",
  "teamMode",
];

function validateSettings(input = {}) {
  const settings = {};

  for (const [key, [min, max, message]] of Object.entries(SETTING_RULES)) {
    // 예전 화면이 새 설정 칸을 안 보내도 기본값으로 처리
    const value = Number(input[key] ?? DEFAULT_SETTINGS[key]);
    if (!Number.isFinite(value) || value < min || value > max) return { error: message };
    settings[key] = Math.round(value);
  }

  BOOLEAN_SETTINGS.forEach((key) => {
    settings[key] = Boolean(input[key]);
  });

  const names = Array.isArray(input.setNames) ? input.setNames : [];
  settings.setNames = [...new Set(names.map((n) => String(n ?? "").trim()).filter(Boolean))].slice(0, 100);

  return { settings };
}

// ─────────────────────────────────────────────
// HTTP: 런처 전용 상태 조회 (서버 PC에서만)
// ─────────────────────────────────────────────
app.get("/api/launcher-status", (req, res) => {
  if (!isLauncherRequest(req)) {
    rejectLauncherRequest(req, res);
    return;
  }

  const roomList = Object.values(rooms).map((room) => ({
    roomCode: room.code,
    phase: room.phase,
    gameStarted: room.gameStarted,
    playerCount: getPlayers(room).length,
  }));

  res.json({
    success: true,
    adminPin: getAdminPin(),
    totalPlayers: roomList.reduce((sum, room) => sum + room.playerCount, 0),
    roomCount: roomList.length,
    rooms: roomList,
  });
});

// 런처가 Cloudflare 주소를 알려주면 방장 화면에 QR로 보여줍니다 (서버 PC에서만)
let publicUrl = "";

app.post("/api/public-url", (req, res) => {
  if (!isLauncherRequest(req)) {
    res.status(404).end();
    return;
  }

  const url = String(req.body?.url || "");
  publicUrl = /^https:\/\/[\w.-]+$/.test(url) ? url : "";

  for (const [, client] of io.of("/").sockets) {
    if (client.data.isAdmin) client.emit("publicUrl", publicUrl);
  }

  res.json({ success: true });
});

// 런처의 [PIN 새로 만들기]: PIN을 바꾸고, 예전 PIN으로 관리자가 된 다른 기기는 관리자 해제
app.post("/api/admin-pin", (req, res) => {
  if (!isLauncherRequest(req)) {
    res.status(404).end();
    return;
  }

  try {
    changeAdminPin(req.body?.pin);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
    return;
  }

  let revoked = 0;
  for (const [, client] of io.of("/").sockets) {
    if (client.data.isAdmin && !isLocalRequest(client.handshake.address, client.handshake.headers)) {
      client.data.isAdmin = false;
      client.data.adminToken = null;
      client.emit("adminStatus", { isAdmin: false });
      revoked += 1;
    }
  }

  console.log(`관리자 PIN을 새로 만들었습니다. (다른 기기 관리자 ${revoked}명 해제)`);
  res.json({ success: true, revoked });
});

// ─────────────────────────────────────────────
// Socket.IO
// ─────────────────────────────────────────────
io.on("connection", (socket) => {
  socket.data.isAdmin = isLocalRequest(socket.handshake.address, socket.handshake.headers);
  socket.data.ip = clientIp(socket.handshake.address, socket.handshake.headers);
  socket.emit("adminStatus", { isAdmin: socket.data.isAdmin });
  if (socket.data.isAdmin) socket.emit("publicUrl", publicUrl);

  // 모든 이벤트를 안전하게 감싸서, 잘못된 요청 하나로 서버 전체가 꺼지지 않게 합니다.
  const on = (eventName, handler, { admin = false } = {}) => {
    socket.on(eventName, (...args) => {
      const callback = typeof args[args.length - 1] === "function" ? args.pop() : () => {};
      const payload = args[0] && typeof args[0] === "object" ? args[0] : {};
      let replied = false;
      const reply = (data) => {
        if (replied) return;
        replied = true;
        try {
          callback(data);
        } catch (error) {
          console.error(`[${eventName}] 응답 실패`, error);
        }
      };

      if (admin && !socket.data.isAdmin) {
        reply({ success: false, needAdmin: true, message: "관리자 PIN이 필요합니다." });
        return;
      }

      try {
        handler(payload, reply);
      } catch (error) {
        console.error(`[${eventName}] 처리 중 오류`, error);
        reply({ success: false, message: "서버에서 오류가 발생했습니다. 다시 시도해주세요." });
      }
    });
  };

  // 현재 소켓이 들어가 있는 방과 사용자
  const current = () => {
    const room = rooms[socket.data.roomCode];
    if (!room) return {};
    const user = findUser(room, socket.data.userId);
    if (!user || user.socketId !== socket.id) return {};
    return { room, user, roomCode: room.code };
  };

  const requireHost = (reply) => {
    const ctx = current();
    if (!ctx.room) {
      reply({ success: false, message: "방이 존재하지 않습니다." });
      return null;
    }
    if (ctx.user.role !== "host") {
      reply({ success: false, message: "방장만 할 수 있는 작업입니다." });
      return null;
    }
    return ctx;
  };

  const attach = (room, user) => {
    // 다른 방에 들어가 있던 소켓이면 이전 방에서 먼저 나갑니다
    const previous = current();
    if (previous.room && previous.roomCode !== room.code) {
      socket.leave(previous.roomCode);
      removeUser(previous.roomCode, previous.user.id);
    }

    clearTimeout(user.removeTimer);
    user.removeTimer = null;

    // 같은 자리에 다른 탭(탭 복제 등)이 붙어 있었다면 그쪽은 연결을 정리
    if (user.socketId && user.socketId !== socket.id) {
      const oldSocket = getSocket(user.socketId);
      if (oldSocket) {
        oldSocket.leave(room.code);
        oldSocket.data.roomCode = null;
        oldSocket.data.userId = null;
        oldSocket.emit("sessionMoved", { message: "다른 탭이나 기기에서 같은 자리로 접속했습니다." });
      }
    }

    user.socketId = socket.id;
    user.disconnectedAt = null;
    user.connected = true;
    socket.data.roomCode = room.code;
    socket.data.userId = user.id;
    socket.join(room.code);
  };

  on("adminLogin", ({ pin, token: savedToken }, reply) => {
    if (socket.data.isAdmin) {
      reply({ success: true, adminToken: socket.data.adminToken || null });
      return;
    }

    // 재연결: PIN을 맞혔을 때 받은 관리자 확인증(토큰)을 다시 내밀면 PIN 없이 관리자로 복귀
    if (savedToken !== undefined) {
      if (!isValidAdminToken(savedToken)) {
        reply({ success: false, tokenExpired: true, message: "관리자 확인이 만료됐어요. PIN을 다시 입력하세요." });
        return;
      }
      socket.data.isAdmin = true;
      socket.data.adminToken = String(savedToken);
      socket.emit("adminStatus", { isAdmin: true });
      socket.emit("publicUrl", publicUrl);
      reply({ success: true, adminToken: String(savedToken) });
      return;
    }

    // PIN 확인 + IP별 시도 제한 (security.js)
    const result = tryAdminPin(socket.data.ip, pin);
    if (!result.success) {
      reply({ success: false, message: result.message });
      return;
    }

    const token = result.token;
    socket.data.isAdmin = true;
    socket.data.adminToken = token;
    socket.emit("adminStatus", { isAdmin: true });
    socket.emit("publicUrl", publicUrl);
    reply({ success: true, adminToken: token });
  });

  on(
    "createRoom",
    ({ nickname, clientKey }, reply) => {
      const name = cleanNickname(nickname);
      const key = cleanClientKey(clientKey);

      if (!name) return reply({ success: false, message: "닉네임을 입력하세요." });
      if (!key) return reply({ success: false, message: "잘못된 접속 정보입니다. 새로고침해주세요." });

      const roomCode = makeRoomCode();

      const room = {
        code: roomCode,
        users: [],
        currentQuizIndex: 0,
        currentQuiz: null,
        currentTimeLimit: 0,
        currentQuizStartedAt: null,
        currentQuizEndAt: null,
        answers: {},
        penalties: {},
        penaltyApplied: false,
        gameStarted: false,
        phase: "lobby",
        settings: { ...savedGameSettings },
        autoNextTimer: null,
        autoNextAt: null,
        autoRevealTimer: null,
        autoRevealAt: null,
        quizList: [],
        usedQuizIds: [],
        finalRanking: null,
        bannedKeys: new Set(),
        history: [],
        finalTeamRanking: null,
        preparedQuizList: null,
        preparedKey: null,
      };

      const host = { id: makePublicId(), key, nickname: name, role: "host", score: 0, submitted: false };
      room.users.push(host);
      rooms[roomCode] = room;
      attach(room, host);

      reply({ success: true, ...getRoomSnapshot(room, host) });
      broadcastUsers(roomCode);
    },
    { admin: true }
  );

  on("joinRoom", ({ roomCode, nickname, clientKey }, reply) => {
    const code = String(roomCode ?? "").trim();
    const room = rooms[code];
    const name = cleanNickname(nickname);
    const key = cleanClientKey(clientKey);

    // 참여코드를 무작위로 계속 넣어 남의 방에 들어오는 것을 막음 (security.js)
    const locked = joinLockMessage(socket.data.ip, socket.data.joinFails || 0);
    if (locked) return reply({ success: false, message: locked });

    if (!room) {
      socket.data.joinFails = (socket.data.joinFails || 0) + 1;
      recordJoinFail(socket.data.ip);
      return reply({ success: false, message: "방이 존재하지 않습니다. 참여코드를 확인하세요." });
    }
    if (!name) return reply({ success: false, message: "닉네임을 입력하세요." });
    if (!key) return reply({ success: false, message: "잘못된 접속 정보입니다. 새로고침해주세요." });

    if (room.bannedKeys.has(key)) {
      return reply({ success: false, message: "방장에 의해 퇴장되어 이 방에 다시 들어갈 수 없습니다." });
    }

    // 같은 기기(같은 탭)가 다시 들어오면 기존 자리로 복귀
    const existing = findUserByKey(room, key);
    if (existing) {
      attach(room, existing);
      reply({ success: true, ...getRoomSnapshot(room, existing) });
      broadcastUsers(code);
      return;
    }

    if (room.gameStarted && !room.settings.allowLateJoin) {
      return reply({ success: false, message: "이미 게임이 시작되어 중간 입장이 불가능합니다." });
    }

    if (getPlayers(room).length >= room.settings.maxPlayers) {
      return reply({ success: false, message: "참가 인원이 가득 찼습니다." });
    }

    if (
      !room.settings.allowDuplicateNicknames &&
      room.users.some((user) => normalizeNickname(user.nickname) === normalizeNickname(name))
    ) {
      return reply({ success: false, message: "이미 사용 중인 닉네임입니다." });
    }

    const player = { id: makePublicId(), key, nickname: name, role: "player", score: 0, submitted: false, team: null };
    if (room.settings.teamMode && room.gameStarted) player.team = smallestTeam(room, getPlayers(room));
    room.users.push(player);
    attach(room, player);

    reply({ success: true, ...getRoomSnapshot(room, player) });
    broadcastUsers(code);
  });

  // 새로고침·화면 꺼짐 등으로 끊겼다가 돌아온 경우
  on("rejoinRoom", ({ roomCode, clientKey }, reply) => {
    const room = rooms[String(roomCode ?? "")];
    const key = cleanClientKey(clientKey);
    const user = room && key ? findUserByKey(room, key) : null;

    if (!user) return reply({ success: false, message: "이전 방에 다시 들어갈 수 없습니다." });

    attach(room, user);
    if (user.role === "host") {
      // 방장 자리로 돌아와도 관리자 권한은 따로 확인 (서버 PC이거나, 지금 PIN으로 받은 확인증이 있어야 함)
      // → PIN을 새로 만들면 예전 PIN으로 방을 만든 기기는 새로고침해도 관리자로 돌아오지 못함
      //   (방 진행은 계속 가능, 문제 관리처럼 정답이 보이는 기능만 새 PIN 필요)
      socket.emit("adminStatus", { isAdmin: Boolean(socket.data.isAdmin) });
      if (socket.data.isAdmin) socket.emit("publicUrl", publicUrl);
      io.to(room.code).emit("hostStatus", { connected: true });
    }

    reply({ success: true, ...getRoomSnapshot(room, user) });
    broadcastUsers(room.code);
  });

  on("updateRoomSettings", ({ settings }, reply) => {
    const ctx = requireHost(reply);
    if (!ctx) return;

    const { settings: next, error } = validateSettings(settings);
    if (error) return reply({ success: false, message: error });

    const playerCount = getPlayers(ctx.room).length;
    if (next.maxPlayers < playerCount) {
      return reply({
        success: false,
        message: `현재 참가자가 ${playerCount}명이라 최대 인원을 그보다 낮게 설정할 수 없습니다.`,
      });
    }

    ctx.room.settings = next;
    savedGameSettings = { ...next };
    saveGameSettings(savedGameSettings);
    clearPreparedList(ctx.room);

    // 조 수를 줄였으면 없어진 조에 있던 참가자는 조 선택 해제
    getPlayers(ctx.room).forEach((user) => {
      if (user.team && !isValidTeam(ctx.room, user.team)) user.team = null;
    });

    reply({ success: true, settings: next });
    io.to(ctx.roomCode).emit("updateSettings", next);
    broadcastUsers(ctx.roomCode);
  });

  // ── 문제 세트 (엑셀 파일) ──────────────────
  // 세트 작업은 파일 입출력이라 실패할 수 있어서(엑셀에서 열려 있음 등) 오류 메시지를 그대로 돌려줍니다.
  const setTask = (reply, task) => {
    try {
      reply({ success: true, ...(task() || {}) });
    } catch (error) {
      reply({ success: false, message: error.message });
    }
  };

  on("getSets", (payload, reply) => setTask(reply, () => ({ ...quizStore.list(), folder: quizStore.dir })), { admin: true });

  on(
    "getSet",
    ({ name }, reply) =>
      setTask(reply, () => {
        const room = rooms[socket.data.roomCode];
        return { name, ...quizStore.get(String(name ?? "")), usedQuizIds: room?.usedQuizIds || [] };
      }),
    { admin: true }
  );

  on("getTemplate", (payload, reply) =>
    setTask(reply, () => ({ fileName: "문제세트_양식.xlsx", data: quizStore.templateBuffer().toString("base64") })), { admin: true });

  on("createSet", ({ name }, reply) => setTask(reply, () => ({ name: quizStore.create(name) })), { admin: true });

  on(
    "renameSet",
    ({ name, newName }, reply) =>
      setTask(reply, () => {
        const renamed = quizStore.rename(String(name ?? ""), newName);
        // 게임 설정에 골라둔 세트 이름도 같이 바꿈
        const fix = (list) => list.map((n) => (n === name ? renamed : n));
        savedGameSettings = { ...savedGameSettings, setNames: fix(savedGameSettings.setNames || []) };
        saveGameSettings(savedGameSettings);
        Object.values(rooms).forEach((room) => {
          room.settings.setNames = fix(room.settings.setNames || []);
          io.to(room.code).emit("updateSettings", room.settings);
        });
        return { name: renamed };
      }),
    { admin: true }
  );

  on("deleteSet", ({ name }, reply) => setTask(reply, () => quizStore.remove(String(name ?? ""))), { admin: true });

  on(
    "resetUsedQuizHistory",
    (payload, reply) => {
      const ctx = requireHost(reply);
      if (!ctx) return;

      ctx.room.usedQuizIds = [];
      reply({ success: true, usedQuizIds: [] });
      io.to(ctx.roomCode).emit("updateQuizUsage", []);
    },
    { admin: true }
  );

  on(
    "addQuiz",
    ({ setName, quiz }, reply) => {
      const { data, error } = normalizeQuizInput(quiz);
      if (error) return reply({ success: false, message: error });
      setTask(reply, () => quizStore.addQuiz(String(setName ?? ""), data));
    },
    { admin: true }
  );

  on(
    "updateQuiz",
    ({ setName, quiz }, reply) => {
      const { data, error } = normalizeQuizInput(quiz);
      if (error) return reply({ success: false, message: error });
      setTask(reply, () => quizStore.updateQuiz(String(setName ?? ""), String(quiz?.id ?? ""), data));
    },
    { admin: true }
  );

  on(
    "deleteQuiz",
    ({ setName, quizId }, reply) =>
      setTask(reply, () => {
        quizStore.deleteQuiz(String(setName ?? ""), String(quizId ?? ""));
        Object.values(rooms).forEach((room) => {
          room.usedQuizIds = room.usedQuizIds.filter((id) => String(id) !== String(quizId));
        });
      }),
    { admin: true }
  );

  on("startGame", (payload, reply) => {
    const ctx = requireHost(reply);
    if (!ctx) return;
    const { room, roomCode } = ctx;

    // 미리보기로 순서를 확인했고 그 뒤 설정·세트가 안 바뀌었으면 그 순서 그대로
    let quizList;
    let skipped = [];
    if (room.preparedQuizList && room.preparedKey === preparedKeyOf(room)) {
      ({ quizList, skipped } = room.preparedQuizList);
    } else {
      const built = buildQuizList(room);
      if (built.error) return reply({ success: false, message: built.error });
      ({ quizList, skipped } = built);
    }
    clearPreparedList(room);

    clearAutoNextTimer(room);
    room.gameStarted = true;
    room.currentQuizIndex = 0;
    room.quizList = quizList.map((quiz) => ({ ...quiz }));
    room.finalRanking = null;
    room.finalTeamRanking = null;
    room.history = [];
    room.users.forEach((user) => {
      user.score = 0;
      user.submitted = false;
    });
    assignMissingTeams(room, getPlayers(room));

    reply({ success: true, skipped });
    broadcastUsers(roomCode);
    startCurrentQuiz(roomCode);
  });

  // ── 게임 시작 전 문제 미리보기 ──
  // 랜덤 순서여도 여기서 정한 순서로 게임이 시작됨 ([다시 섞기]를 누르면 새로 정함)
  // 모든 세트의 문제와 정답이 보이므로 방장이면서 관리자일 때만
  on(
    "previewGame",
    ({ reshuffle } = {}, reply) => {
      const ctx = requireHost(reply);
      if (!ctx) return;
      const { room } = ctx;
      if (room.gameStarted) return reply({ success: false, message: "게임이 진행 중입니다." });

      if (reshuffle || !room.preparedQuizList || room.preparedKey !== preparedKeyOf(room)) {
        const built = buildQuizList(room);
        if (built.error) return reply({ success: false, message: built.error });
        room.preparedQuizList = built;
        room.preparedKey = preparedKeyOf(room);
      }

      const { quizList, skipped } = room.preparedQuizList;
      reply({
        success: true,
        skipped,
        random: Boolean(room.settings.randomQuestionOrder),
        quizzes: quizList.map((quiz, index) => ({
          number: index + 1,
          id: quiz.id,
          setName: quiz.setName || "",
          question: quiz.question,
          quizType: quiz.quizType || "multiple",
          category: quiz.category || "",
          answer: correctAnswerText(quiz),
          timeLimit: getQuizTime(quiz, room),
          hasMedia: Boolean(quiz.mediaUrl),
        })),
      });
    },
    { admin: true }
  );

  // ── 게임 중 문제 건너뛰기 (점수 없이 다음 문제로) ──
  on("skipQuiz", (payload, reply) => {
    const ctx = requireHost(reply);
    if (!ctx) return;
    const { room, roomCode } = ctx;
    if (room.phase !== "quiz") return reply({ success: false, message: "문제를 푸는 중에만 건너뛸 수 있습니다." });

    const quiz = room.quizList[room.currentQuizIndex];
    clearAutoNextTimer(room);
    // 점수는 정답 공개 때 더하므로, 공개 전에 건너뛰면 아무도 점수를 받지 않음
    recordQuizResult(room, quiz, getPlayers(room), { skipped: true });
    // 건너뛴 문제는 "출제됨"으로 치지 않음 (다음에 다시 낼 수 있게)
    room.usedQuizIds = room.usedQuizIds.filter((id) => String(id) !== String(quiz.id));
    io.to(roomCode).emit("updateQuizUsage", room.usedQuizIds);

    reply(moveToNextQuiz(roomCode));
  });

  // ── 팀전: 참가자가 조 고르기 (대기실에서만, 게임 중에는 바꿀 수 없음) ──
  on("chooseTeam", ({ team }, reply) => {
    const { room, user, roomCode } = current();
    if (!room) return reply({ success: false, message: "방이 존재하지 않습니다." });
    if (user.role !== "player") return reply({ success: false, message: "참가자만 조를 고를 수 있습니다." });
    if (!room.settings.teamMode) return reply({ success: false, message: "팀전이 아닙니다." });
    if (room.gameStarted) return reply({ success: false, message: "게임 중에는 조를 바꿀 수 없습니다." });
    if (!isValidTeam(room, team)) return reply({ success: false, message: "조를 다시 골라주세요." });

    user.team = Number(team);
    reply({ success: true, team: user.team });
    broadcastUsers(roomCode);
  });

  // ── 게임이 끝난 뒤 진행자가 버튼을 눌렀을 때만: 문제별 정답률 · 결과 엑셀 ──
  on("getResultStats", (payload, reply) => {
    const ctx = requireHost(reply);
    if (!ctx) return;
    if (!(ctx.room.history || []).length) return reply({ success: false, message: "아직 진행한 문제가 없습니다." });
    reply({ success: true, stats: buildStats(ctx.room) });
  });

  on("exportResult", (payload, reply) => {
    const ctx = requireHost(reply);
    if (!ctx) return;
    const { room } = ctx;
    if (!(room.history || []).length) return reply({ success: false, message: "아직 진행한 문제가 없습니다." });
    const ranking = room.finalRanking || getRanking(room);
    const teamRanking = room.finalTeamRanking || getTeamRanking(room, getPlayers(room));
    const buffer = buildResultWorkbook(room, ranking, teamRanking);
    reply({ success: true, fileName: resultFileName(), data: buffer.toString("base64") });
  });

  on("submitAnswer", ({ selectedAnswer }, reply) => {
    const { room, user, roomCode } = current();

    if (!room) return reply({ success: false, message: "방이 존재하지 않습니다." });
    if (user.role === "host") return reply({ success: false, message: "관리자는 답안을 제출할 수 없습니다." });
    if (room.phase !== "quiz") return reply({ success: false, message: "지금은 답안을 제출할 수 없습니다." });
    if (Date.now() > room.currentQuizEndAt + SUBMIT_GRACE_MS) {
      return reply({ success: false, message: "시간이 종료되었습니다." });
    }
    if (room.answers[user.id]) return reply({ success: false, message: "이미 제출했습니다." });

    const quiz = room.quizList[room.currentQuizIndex];
    const quizType = quiz.quizType || "multiple";
    let answer;

    if (quizType === "short") {
      answer = cleanText(selectedAnswer, 200);
      if (!answer) return reply({ success: false, message: "답안을 입력하세요." });
    } else {
      answer = Number(selectedAnswer);
      const allowed = quizType === "multiple" ? [1, 2, 3, 4] : [1, 2];
      if (!allowed.includes(answer)) return reply({ success: false, message: "올바른 답안을 선택하세요." });
    }

    const isCorrect = checkAnswer(quiz, answer);
    let speedBonus = 0;

    if (isCorrect && room.settings.speedBonusEnabled) {
      const totalMs = room.currentTimeLimit * 1000;
      const remainingMs = Math.max(0, room.currentQuizEndAt - Date.now());
      speedBonus = Math.round((remainingMs / totalMs) * room.settings.speedBonusMax);
    }

    const earnedScore = isCorrect ? room.settings.baseScore + speedBonus : 0;

    room.answers[user.id] = { selectedAnswer: answer, isCorrect, earnedScore, speedBonus };
    user.submitted = true;

    // 정답 여부는 정답 공개 때 알려줍니다 (제출 직후 결과가 다른 사람에게 새지 않도록)
    reply({ success: true });
    broadcastUsers(roomCode);
  });

  on("revealAnswer", (payload, reply) => {
    const ctx = requireHost(reply);
    if (!ctx) return;
    const { room, roomCode } = ctx;

    if (room.phase !== "quiz") return reply({ success: false, message: "지금은 정답을 공개할 수 없습니다." });

    reply({ success: true });
    revealCurrentQuiz(roomCode);
  });

  on("nextQuiz", (payload, reply) => {
    const ctx = requireHost(reply);
    if (!ctx) return;
    if (ctx.room.phase !== "result") return reply({ success: false, message: "먼저 정답을 공개하세요." });
    reply(moveToNextQuiz(ctx.roomCode));
  });

  on("endGameNow", (payload, reply) => {
    const ctx = requireHost(reply);
    if (!ctx) return;
    if (!ctx.room.gameStarted) return reply({ success: false, message: "진행 중인 게임이 없습니다." });
    endGame(ctx.roomCode);
    reply({ success: true });
  });

  on("returnToLobby", (payload, reply) => {
    const ctx = requireHost(reply);
    if (!ctx) return;
    const { room, roomCode } = ctx;

    clearAutoNextTimer(room);
    room.gameStarted = false;
    room.phase = "lobby";
    room.currentQuiz = null;
    room.currentQuizStartedAt = null;
    room.currentQuizEndAt = null;
    room.answers = {};
    room.penalties = {};
    room.penaltyApplied = false;
    room.quizList = [];
    room.finalRanking = null;
    room.finalTeamRanking = null;
    clearPreparedList(room);
    room.autoNextAt = null;
    room.autoRevealAt = null;

    if (room.settings.resetUsedQuestionsOnLobby) room.usedQuizIds = [];

    room.users.forEach((user) => {
      user.score = 0;
      user.submitted = false;
    });

    reply({ success: true });
    broadcastUsers(roomCode);
    io.to(roomCode).emit("updateQuizUsage", room.usedQuizIds);
    io.to(roomCode).emit("backToLobby");
  });

  on("kickPlayer", ({ userId }, reply) => {
    const ctx = requireHost(reply);
    if (!ctx) return;
    const { room, roomCode } = ctx;

    const target = findUser(room, String(userId ?? ""));
    if (!target || target.role !== "player") {
      return reply({ success: false, message: "내보낼 참가자를 찾을 수 없습니다." });
    }

    // 같은 브라우저로 다시 들어오지 못하게 막음
    room.bannedKeys.add(target.key);

    const targetSocket = getSocket(target.socketId);
    if (targetSocket) {
      targetSocket.emit("kicked", { message: "방장에 의해 퇴장되었습니다." });
      targetSocket.leave(roomCode);
      targetSocket.data.roomCode = null;
      targetSocket.data.userId = null;
    }

    removeUser(roomCode, target.id);
    reply({ success: true });
  });

  on("leaveRoom", (payload, reply) => {
    const { room, user, roomCode } = current();
    if (room) {
      socket.leave(roomCode);
      removeUser(roomCode, user.id);
    }
    socket.data.roomCode = null;
    socket.data.userId = null;
    reply({ success: true });
  });

  socket.on("disconnect", () => {
    const { room, user, roomCode } = current();
    if (!room) return;

    user.connected = false;
    user.socketId = null;
    broadcastUsers(roomCode);

    if (user.role === "host") {
      io.to(roomCode).emit("hostStatus", { connected: false });
    }

    // 바로 내보내지 않고 기다립니다 (새로고침·화면 꺼짐 대비)
    user.disconnectedAt = Date.now();
    scheduleRemoval(roomCode, user.id);
  });
});

// ─────────────────────────────────────────────
// 게임 문제 목록 · 미리보기 도우미
// ─────────────────────────────────────────────
function buildQuizList(room) {
  let quizzes;
  let skipped = [];
  try {
    ({ quizzes, skipped } = quizStore.collect(room.settings.setNames || []));
  } catch (error) {
    return { error: error.message };
  }
  if (quizzes.length === 0) {
    return {
      error: room.settings.setNames?.length
        ? "고른 문제 세트에 문제가 없습니다. 게임 설정에서 세트를 확인하세요."
        : "저장된 문제가 없습니다. 문제 관리에서 세트를 만들고 문제를 추가하세요.",
    };
  }

  const quizList = makeGameQuizList(quizzes, room.settings, room.usedQuizIds);
  if (quizList.length === 0) {
    return { error: "출제 가능한 새 문제가 없습니다. 출제 기록을 초기화하거나 '이미 출제한 문제 제외'를 꺼주세요." };
  }
  return { quizList, skipped };
}

// 미리보기한 순서를 그대로 써도 되는지 판단하는 값 (설정·출제 기록이 바뀌면 달라짐)
function preparedKeyOf(room) {
  return JSON.stringify([room.settings, room.usedQuizIds]);
}

function clearPreparedList(room) {
  room.preparedQuizList = null;
  room.preparedKey = null;
}

function correctAnswerText(quiz) {
  const type = quiz.quizType || "multiple";
  if (type === "balance") return `A ${quiz.choice1} · B ${quiz.choice2}`;
  if (type === "short") return String(quiz.shortAnswer || "").split(/[|\n]/).map((x) => x.trim()).filter(Boolean).join(" / ");
  if (type === "ox") return Number(quiz.correctAnswer) === 1 ? "O" : "X";
  return `${quiz.correctAnswer}번 · ${quiz[`choice${quiz.correctAnswer}`] ?? ""}`;
}

// ─────────────────────────────────────────────
// 진행 중인 게임 저장 · 복구 (persist.js)
// ─────────────────────────────────────────────
const roomPersistence = createRoomPersistence({
  dir: dataDir,
  rooms,
  onRestore(room) {
    // 모두 "연결 끊김"으로 시작 → 돌아오지 않으면 원래 규칙대로 정리
    room.users.forEach((user) => scheduleRemoval(room.code, user.id));

    // 문제 푸는 중이었고 자동 정답 공개를 켰다면 다시 예약
    if (room.phase === "quiz" && room.settings.autoReveal && room.autoRevealAt) {
      const quizIndex = room.currentQuizIndex;
      room.autoRevealTimer = setTimeout(() => {
        const latest = rooms[room.code];
        if (latest && latest.phase === "quiz" && latest.currentQuizIndex === quizIndex) revealCurrentQuiz(room.code);
      }, Math.max(1000, room.autoRevealAt - Date.now()));
    }
    // 정답 공개 화면이었고 자동 다음 문제를 켰다면 다시 예약
    if (room.phase === "result" && room.settings.autoNext && room.autoNextAt) {
      room.autoNextAt = Math.max(Date.now() + 3000, room.autoNextAt);
      room.autoNextTimer = setTimeout(() => moveToNextQuiz(room.code), room.autoNextAt - Date.now());
    }
  },
});
const restoredRooms = roomPersistence.restore();
if (restoredRooms > 0) console.log(`저장해 둔 게임 ${restoredRooms}개를 다시 불러왔습니다. 참가자가 다시 접속하면 이어서 진행돼요.`);
roomPersistence.start();

// ─────────────────────────────────────────────
// 화면 파일 제공
// ─────────────────────────────────────────────
const clientDistPath = path.join(__dirname, "../client/dist");
app.use(express.static(clientDistPath));
app.get(/.*/, (req, res) => {
  res.sendFile(path.join(clientDistPath, "index.html"));
});

process.on("uncaughtException", (error) => {
  console.error("처리되지 않은 오류:", error);
});

process.on("unhandledRejection", (error) => {
  console.error("처리되지 않은 Promise 오류:", error);
});

const PORT = Number(process.env.PORT) || 5000;

if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`데이터 폴더: ${dataDir}`);
    console.log(`문제 폴더: ${setsDir}`);
    // 런처가 PIN을 정해 넘겨준 경우엔 런처 화면에 보이므로 로그 파일에 남기지 않음
    if (!process.env.QUIZLIVE_ADMIN_PIN) console.log(`관리자 PIN: ${getAdminPin()}`);
  });
}

module.exports = { server, io, rooms, roomPersistence, getAdminPin, normalizeTextAnswer, getAcceptedAnswers, checkAnswer, quizStore, setsDir };
